"""Reusable commerce service functions and FastAPI endpoints for Twiggy Genie."""

import math
import uuid
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field as PydanticField
from sqlalchemy import func
from sqlmodel import Session, select

from app.auth import get_current_user
from app.db import get_session
from app.guardrails import (
    HIGH_VALUE_THRESHOLD,
    check_allergens_allowed,
    check_diet_allowed,
    get_dish_block_reasons,
    sanitize_description,
    validate_dish_for_user,
)
from app.models import CartItem, Dish, Order, OrderConfirmation, Restaurant, User, utc_now

commerce_router = APIRouter(prefix="/api", tags=["commerce"])


class CommerceError(Exception):
    """Domain error mapped cleanly to HTTP errors by FastAPI routes or tool error responses."""

    def __init__(self, status_code: int, detail: str) -> None:
        self.status_code = status_code
        self.detail = detail
        super().__init__(detail)


def _ensure_utc(dt: datetime) -> datetime:
    """Normalize naive datetimes (e.g. from SQLite) to timezone-aware UTC."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def calculate_distance_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Compute great-circle Haversine distance in kilometers."""
    radius_km = 6371.0
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lambda = math.radians(lng2 - lng1)

    a = (
        math.sin(d_phi / 2) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2) ** 2
    )
    c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
    return radius_km * c


def calculate_travel_minutes(user: User, restaurant: Restaurant) -> int:
    """Estimate delivery travel time in minutes from user to restaurant."""
    distance_km = calculate_distance_km(user.lat, user.lng, restaurant.lat, restaurant.lng)
    return max(5, round(distance_km * 4))


def calculate_eta_minutes(user: User, restaurant: Restaurant, prep_minutes: int | float) -> int:
    """Compute total delivery ETA in minutes from prep time and travel time."""
    return round(prep_minutes) + calculate_travel_minutes(user, restaurant)


def _is_dish_safe_for_user(user: User, dish: Dish) -> bool:
    """Check dish diet + allergen compatibility independent of restaurant open status."""
    diet_ok, _ = check_diet_allowed(user.diet, dish)
    allergens_ok, _ = check_allergens_allowed(user.allergens, dish)
    return diet_ok and allergens_ok


def _simulate_order_status(session: Session, order: Order) -> Order:
    """Advance non-cancelled order status deterministically based on elapsed seconds."""
    if order.status == "CANCELLED":
        return order

    elapsed = (utc_now() - _ensure_utc(order.created_at)).total_seconds()
    if elapsed < 15:
        target_status = "PLACED"
    elif elapsed < 30:
        target_status = "ACCEPTED"
    elif elapsed < 45:
        target_status = "PREPARING"
    elif elapsed < 60:
        target_status = "OUT_FOR_DELIVERY"
    else:
        target_status = "DELIVERED"

    if order.status != target_status:
        order.status = target_status
        session.add(order)
        session.commit()
        session.refresh(order)
    return order


def _serialize_order(order: Order) -> dict[str, Any]:
    return {
        "id": order.id,
        "user_id": order.user_id,
        "restaurant_id": order.restaurant_id,
        "items": order.items,
        "total_amount": order.total_amount,
        "delivery_address": order.delivery_address,
        "eta_minutes": order.eta_minutes,
        "status": order.status,
        "created_at": _ensure_utc(order.created_at),
    }


def search_restaurants(
    session: Session,
    user: User,
    city: str | None = None,
    cuisine: str | None = None,
    veg_only: bool = False,
    max_price: int | None = None,
    min_rating: float | None = None,
    max_eta: int | None = None,
    query: str | None = None,
    include_closed: bool = False,
) -> list[dict[str, Any]]:
    """Search restaurants matching city, cuisine, dish safety/price, rating, ETA, and query."""
    target_city = (city or user.city).strip().lower()
    stmt = select(Restaurant).where(func.lower(Restaurant.city) == target_city)
    if not include_closed:
        stmt = stmt.where(Restaurant.is_open == True)  # noqa: E712
    if min_rating is not None:
        stmt = stmt.where(Restaurant.rating >= min_rating)

    candidates = list(session.exec(stmt).all())
    if cuisine:
        cuisine_q = cuisine.strip().lower()
        candidates = [r for r in candidates if cuisine_q in r.cuisine.lower()]

    if not candidates:
        return []

    restaurant_ids = [r.id for r in candidates]
    dishes = list(session.exec(select(Dish).where(Dish.restaurant_id.in_(restaurant_ids))).all())
    dishes_by_restaurant: dict[str, list[Dish]] = defaultdict(list)
    for dish in dishes:
        dishes_by_restaurant[dish.restaurant_id].append(dish)

    query_q = query.strip().lower() if query and query.strip() else None
    results: list[dict[str, Any]] = []

    for restaurant in candidates:
        r_dishes = dishes_by_restaurant.get(restaurant.id, [])
        avg_prep = (
            sum(d.prep_minutes for d in r_dishes) / len(r_dishes) if r_dishes else 20
        )
        eta_minutes = calculate_eta_minutes(user, restaurant, avg_prep)
        if max_eta is not None and eta_minutes > max_eta:
            continue

        safe_dishes = [d for d in r_dishes if _is_dish_safe_for_user(user, d)]
        filtered_dishes = safe_dishes
        if veg_only:
            filtered_dishes = [d for d in filtered_dishes if d.veg_type == "veg"]
        if max_price is not None:
            filtered_dishes = [d for d in filtered_dishes if d.price <= max_price]

        if (veg_only or max_price is not None) and not filtered_dishes:
            continue

        if query_q is not None:
            name_or_cuisine_match = (
                query_q in restaurant.name.lower() or query_q in restaurant.cuisine.lower()
            )
            dish_match = any(query_q in d.name.lower() for d in filtered_dishes)
            if not (name_or_cuisine_match or dish_match):
                continue

        results.append(
            {
                "id": restaurant.id,
                "name": restaurant.name,
                "city": restaurant.city,
                "cuisine": restaurant.cuisine,
                "description": sanitize_description(restaurant.description),
                "lat": restaurant.lat,
                "lng": restaurant.lng,
                "rating": restaurant.rating,
                "open_hours": restaurant.open_hours,
                "is_open": restaurant.is_open,
                "price_band": restaurant.price_band,
                "eta_minutes": eta_minutes,
            }
        )

    results.sort(key=lambda r: (-r["rating"], r["eta_minutes"], r["id"]))
    return results


def get_menu(
    session: Session,
    user: User,
    restaurant_id: str,
    max_price: int | None = None,
    min_spice: int | None = None,
    max_spice: int | None = None,
    safe_only: bool = False,
) -> dict[str, Any]:
    """Fetch a restaurant's sanitized details and safety-annotated menu."""
    restaurant = session.get(Restaurant, restaurant_id)
    if restaurant is None:
        raise CommerceError(status.HTTP_404_NOT_FOUND, f"Restaurant '{restaurant_id}' not found.")

    dishes = list(
        session.exec(
            select(Dish).where(Dish.restaurant_id == restaurant_id).order_by(Dish.id)
        ).all()
    )
    avg_prep = sum(d.prep_minutes for d in dishes) / len(dishes) if dishes else 20
    restaurant_eta = calculate_eta_minutes(user, restaurant, avg_prep)

    annotated_dishes: list[dict[str, Any]] = []
    for dish in dishes:
        blocked_reasons = get_dish_block_reasons(user, restaurant, dish)
        safe_for_user = len(blocked_reasons) == 0

        if safe_only and not safe_for_user:
            continue
        if max_price is not None and dish.price > max_price:
            continue
        if min_spice is not None and dish.spice_level < min_spice:
            continue
        if max_spice is not None and dish.spice_level > max_spice:
            continue

        annotated_dishes.append(
            {
                "id": dish.id,
                "restaurant_id": dish.restaurant_id,
                "name": dish.name,
                "veg_type": dish.veg_type,
                "jain_friendly": dish.jain_friendly,
                "spice_level": dish.spice_level,
                "allergens": dish.allergens,
                "price": dish.price,
                "prep_minutes": dish.prep_minutes,
                "rating": dish.rating,
                "eta_minutes": calculate_eta_minutes(user, restaurant, dish.prep_minutes),
                "safe_for_user": safe_for_user,
                "blocked_reasons": blocked_reasons,
            }
        )

    return {
        "restaurant": {
            "id": restaurant.id,
            "name": restaurant.name,
            "city": restaurant.city,
            "cuisine": restaurant.cuisine,
            "description": sanitize_description(restaurant.description),
            "lat": restaurant.lat,
            "lng": restaurant.lng,
            "rating": restaurant.rating,
            "open_hours": restaurant.open_hours,
            "is_open": restaurant.is_open,
            "price_band": restaurant.price_band,
            "eta_minutes": restaurant_eta,
        },
        "dishes": annotated_dishes,
    }


def _load_cart_context(
    session: Session, user: User
) -> tuple[list[CartItem], Restaurant | None, dict[str, Dish]]:
    assert user.id is not None
    cart_items = list(
        session.exec(
            select(CartItem).where(CartItem.user_id == user.id).order_by(CartItem.id)
        ).all()
    )
    if not cart_items:
        return [], None, {}

    restaurant = session.get(Restaurant, cart_items[0].restaurant_id)
    dish_ids = [item.dish_id for item in cart_items]
    dishes = list(session.exec(select(Dish).where(Dish.id.in_(dish_ids))).all())
    dish_map = {d.id: d for d in dishes}
    return cart_items, restaurant, dish_map


def view_cart(session: Session, user: User) -> dict[str, Any]:
    """Return the current user's cart summary, total amount, ETA, and high-value flag."""
    cart_items, restaurant, dish_map = _load_cart_context(session, user)
    if not cart_items or restaurant is None:
        return {
            "restaurant_id": None,
            "restaurant_name": None,
            "items": [],
            "total_amount": 0,
            "eta_minutes": None,
            "requires_high_value_reconfirm": False,
        }

    items: list[dict[str, Any]] = []
    total_amount = 0
    max_prep = 0
    for cart_item in cart_items:
        dish = dish_map.get(cart_item.dish_id)
        if dish is None:
            continue
        line_total = dish.price * cart_item.quantity
        total_amount += line_total
        max_prep = max(max_prep, dish.prep_minutes)
        items.append(
            {
                "id": cart_item.id,
                "dish_id": dish.id,
                "name": dish.name,
                "veg_type": dish.veg_type,
                "jain_friendly": dish.jain_friendly,
                "spice_level": dish.spice_level,
                "allergens": dish.allergens,
                "price": dish.price,
                "prep_minutes": dish.prep_minutes,
                "quantity": cart_item.quantity,
                "line_total": line_total,
            }
        )

    return {
        "restaurant_id": restaurant.id,
        "restaurant_name": restaurant.name,
        "items": items,
        "total_amount": total_amount,
        "eta_minutes": calculate_eta_minutes(user, restaurant, max_prep),
        "requires_high_value_reconfirm": total_amount > HIGH_VALUE_THRESHOLD,
    }


def add_to_cart(
    session: Session,
    user: User,
    dish_id: str,
    quantity: int = 1,
    replace_cart: bool = False,
) -> dict[str, Any]:
    """Validate guardrails and single-restaurant constraint, then add a dish to the user's cart."""
    if quantity < 1:
        raise CommerceError(status.HTTP_400_BAD_REQUEST, "Quantity must be at least 1.")

    dish = session.get(Dish, dish_id)
    if dish is None:
        raise CommerceError(status.HTTP_404_NOT_FOUND, f"Dish '{dish_id}' not found.")

    restaurant = session.get(Restaurant, dish.restaurant_id)
    if restaurant is None:
        raise CommerceError(
            status.HTTP_404_NOT_FOUND,
            f"Restaurant '{dish.restaurant_id}' for dish '{dish_id}' not found.",
        )

    try:
        validate_dish_for_user(user, restaurant, dish)
    except ValueError as exc:
        raise CommerceError(status.HTTP_400_BAD_REQUEST, str(exc)) from exc

    assert user.id is not None
    existing_items = list(session.exec(select(CartItem).where(CartItem.user_id == user.id)).all())
    if existing_items:
        if replace_cart:
            for item in existing_items:
                session.delete(item)
            session.flush()
            existing_items = []
        elif existing_items[0].restaurant_id != restaurant.id:
            existing_restaurant_id = existing_items[0].restaurant_id
            raise CommerceError(
                status.HTTP_400_BAD_REQUEST,
                f"Cart already contains items from restaurant '{existing_restaurant_id}'. "
                "Pass replace_cart=true to clear the existing cart and switch restaurants.",
            )

    matching_item = next((item for item in existing_items if item.dish_id == dish.id), None)
    if matching_item is not None:
        matching_item.quantity += quantity
        session.add(matching_item)
    else:
        session.add(
            CartItem(
                user_id=user.id,
                restaurant_id=restaurant.id,
                dish_id=dish.id,
                quantity=quantity,
            )
        )

    session.commit()
    return view_cart(session, user)


def preview_order(session: Session, user: User) -> dict[str, Any]:
    """Re-validate the cart and create a short-lived OrderConfirmation snapshot."""
    cart_items, restaurant, dish_map = _load_cart_context(session, user)
    if not cart_items or restaurant is None:
        raise CommerceError(status.HTTP_400_BAD_REQUEST, "Cart is empty.")

    items_snapshot: list[dict[str, Any]] = []
    total_amount = 0
    max_prep = 0
    for cart_item in cart_items:
        dish = dish_map.get(cart_item.dish_id)
        if dish is None:
            raise CommerceError(
                status.HTTP_404_NOT_FOUND,
                f"Dish '{cart_item.dish_id}' in cart no longer exists.",
            )
        try:
            validate_dish_for_user(user, restaurant, dish)
        except ValueError as exc:
            raise CommerceError(status.HTTP_400_BAD_REQUEST, str(exc)) from exc

        line_total = dish.price * cart_item.quantity
        total_amount += line_total
        max_prep = max(max_prep, dish.prep_minutes)
        items_snapshot.append(
            {
                "dish_id": dish.id,
                "name": dish.name,
                "price": dish.price,
                "quantity": cart_item.quantity,
                "line_total": line_total,
            }
        )

    assert user.id is not None
    now = utc_now()
    expires_at = now + timedelta(minutes=10)
    requires_high_value = total_amount > HIGH_VALUE_THRESHOLD
    eta_minutes = calculate_eta_minutes(user, restaurant, max_prep)
    confirmation_id = f"conf_{uuid.uuid4().hex[:16]}"

    confirmation = OrderConfirmation(
        id=confirmation_id,
        user_id=user.id,
        restaurant_id=restaurant.id,
        items_snapshot=items_snapshot,
        total_amount=total_amount,
        requires_high_value_reconfirm=requires_high_value,
        used=False,
        expires_at=expires_at,
        created_at=now,
    )
    session.add(confirmation)
    session.commit()

    return {
        "confirmation_id": confirmation_id,
        "restaurant_id": restaurant.id,
        "restaurant_name": restaurant.name,
        "items": items_snapshot,
        "total_amount": total_amount,
        "delivery_address": user.address,
        "eta_minutes": eta_minutes,
        "requires_high_value_reconfirm": requires_high_value,
        "expires_at": expires_at,
    }


def place_order(
    session: Session,
    user: User,
    confirmation_id: str,
    high_value_confirmed: bool = False,
) -> dict[str, Any]:
    """Place an order from an unexpired, unused OrderConfirmation owned by the user."""
    if not confirmation_id or not confirmation_id.strip():
        raise CommerceError(status.HTTP_400_BAD_REQUEST, "confirmation_id is required.")

    confirmation = session.get(OrderConfirmation, confirmation_id.strip())
    if confirmation is None or confirmation.user_id != user.id:
        raise CommerceError(status.HTTP_400_BAD_REQUEST, "Invalid confirmation_id.")
    if confirmation.used:
        raise CommerceError(
            status.HTTP_400_BAD_REQUEST,
            "This confirmation_id has already been used.",
        )
    if _ensure_utc(confirmation.expires_at) < utc_now():
        raise CommerceError(
            status.HTTP_400_BAD_REQUEST,
            "This confirmation_id has expired. Please preview the order again.",
        )
    if confirmation.requires_high_value_reconfirm and not high_value_confirmed:
        raise CommerceError(
            status.HTTP_400_BAD_REQUEST,
            f"Order total ₹{confirmation.total_amount} exceeds ₹{HIGH_VALUE_THRESHOLD} and requires high_value_confirmed=true.",
        )

    restaurant = session.get(Restaurant, confirmation.restaurant_id)
    if restaurant is None:
        raise CommerceError(status.HTTP_400_BAD_REQUEST, "Restaurant no longer exists.")
    if not restaurant.is_open:
        raise CommerceError(
            status.HTTP_400_BAD_REQUEST,
            f"Restaurant '{restaurant.name}' ({restaurant.id}) is currently closed.",
        )

    dish_ids = [item["dish_id"] for item in confirmation.items_snapshot]
    dishes = list(session.exec(select(Dish).where(Dish.id.in_(dish_ids))).all())
    dish_map = {d.id: d for d in dishes}
    max_prep = 0
    for item in confirmation.items_snapshot:
        dish = dish_map.get(item["dish_id"])
        if dish is None:
            raise CommerceError(
                status.HTTP_400_BAD_REQUEST,
                f"Dish '{item['dish_id']}' no longer exists.",
            )
        try:
            validate_dish_for_user(user, restaurant, dish)
        except ValueError as exc:
            raise CommerceError(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
        max_prep = max(max_prep, dish.prep_minutes)

    assert user.id is not None
    order = Order(
        id=f"ORD-{uuid.uuid4().hex[:12].upper()}",
        user_id=user.id,
        restaurant_id=restaurant.id,
        items=confirmation.items_snapshot,
        total_amount=confirmation.total_amount,
        delivery_address=user.address,
        eta_minutes=calculate_eta_minutes(user, restaurant, max_prep),
        status="PLACED",
    )
    confirmation.used = True
    session.add(order)
    session.add(confirmation)

    cart_items = list(session.exec(select(CartItem).where(CartItem.user_id == user.id)).all())
    for cart_item in cart_items:
        session.delete(cart_item)

    session.commit()
    session.refresh(order)
    return _serialize_order(order)


def track_order(session: Session, user: User, order_id: str) -> dict[str, Any]:
    """Fetch a user's order and advance its simulated lifecycle status."""
    order = session.get(Order, order_id)
    if order is None or order.user_id != user.id:
        raise CommerceError(status.HTTP_404_NOT_FOUND, f"Order '{order_id}' not found.")
    order = _simulate_order_status(session, order)
    return _serialize_order(order)


def list_orders(session: Session, user: User) -> list[dict[str, Any]]:
    """Return the authenticated user's past orders (most recent first) with updated statuses."""
    assert user.id is not None
    orders = list(
        session.exec(
            select(Order)
            .where(Order.user_id == user.id)
            .order_by(Order.created_at.desc())
        ).all()
    )
    return [_serialize_order(_simulate_order_status(session, order)) for order in orders]


def cancel_order(session: Session, user: User, order_id: str) -> dict[str, Any]:
    """Cancel a user's order if its current simulated status is PLACED or ACCEPTED."""
    order = session.get(Order, order_id)
    if order is None or order.user_id != user.id:
        raise CommerceError(status.HTTP_404_NOT_FOUND, f"Order '{order_id}' not found.")
    order = _simulate_order_status(session, order)

    if order.status not in ("PLACED", "ACCEPTED"):
        raise CommerceError(
            status.HTTP_400_BAD_REQUEST,
            f"Order '{order_id}' cannot be cancelled in status '{order.status}'.",
        )

    order.status = "CANCELLED"
    session.add(order)
    session.commit()
    session.refresh(order)
    return _serialize_order(order)


class AddToCartRequest(BaseModel):
    dish_id: str
    quantity: int = PydanticField(default=1, ge=1)
    replace_cart: bool = False


class PlaceOrderRequest(BaseModel):
    confirmation_id: str
    high_value_confirmed: bool = False


def _raise_http(exc: CommerceError) -> None:
    raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc


@commerce_router.get("/restaurants")
def list_restaurants_endpoint(
    city: str | None = None,
    cuisine: str | None = None,
    veg_only: bool = False,
    max_price: int | None = Query(default=None, ge=1),
    min_rating: float | None = Query(default=None, ge=0.0, le=5.0),
    max_eta: int | None = Query(default=None, ge=1),
    query: str | None = None,
    include_closed: bool = False,
    current_user: User = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> list[dict[str, Any]]:
    return search_restaurants(
        session=session,
        user=current_user,
        city=city,
        cuisine=cuisine,
        veg_only=veg_only,
        max_price=max_price,
        min_rating=min_rating,
        max_eta=max_eta,
        query=query,
        include_closed=include_closed,
    )


@commerce_router.get("/restaurants/{restaurant_id}/menu")
def get_menu_endpoint(
    restaurant_id: str,
    max_price: int | None = Query(default=None, ge=1),
    min_spice: int | None = Query(default=None, ge=0, le=5),
    max_spice: int | None = Query(default=None, ge=0, le=5),
    safe_only: bool = False,
    current_user: User = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    try:
        return get_menu(
            session=session,
            user=current_user,
            restaurant_id=restaurant_id,
            max_price=max_price,
            min_spice=min_spice,
            max_spice=max_spice,
            safe_only=safe_only,
        )
    except CommerceError as exc:
        _raise_http(exc)


@commerce_router.post("/cart/items")
def add_to_cart_endpoint(
    payload: AddToCartRequest,
    current_user: User = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    try:
        return add_to_cart(
            session=session,
            user=current_user,
            dish_id=payload.dish_id,
            quantity=payload.quantity,
            replace_cart=payload.replace_cart,
        )
    except CommerceError as exc:
        _raise_http(exc)


@commerce_router.get("/cart")
def view_cart_endpoint(
    current_user: User = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    return view_cart(session=session, user=current_user)


@commerce_router.post("/orders/preview")
def preview_order_endpoint(
    current_user: User = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    try:
        return preview_order(session=session, user=current_user)
    except CommerceError as exc:
        _raise_http(exc)


@commerce_router.post("/orders")
def place_order_endpoint(
    payload: PlaceOrderRequest,
    current_user: User = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    try:
        return place_order(
            session=session,
            user=current_user,
            confirmation_id=payload.confirmation_id,
            high_value_confirmed=payload.high_value_confirmed,
        )
    except CommerceError as exc:
        _raise_http(exc)


@commerce_router.get("/orders")
def list_orders_endpoint(
    current_user: User = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> list[dict[str, Any]]:
    return list_orders(session=session, user=current_user)


@commerce_router.get("/orders/{order_id}")
def track_order_endpoint(
    order_id: str,
    current_user: User = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    try:
        return track_order(session=session, user=current_user, order_id=order_id)
    except CommerceError as exc:
        _raise_http(exc)


@commerce_router.post("/orders/{order_id}/cancel")
def cancel_order_endpoint(
    order_id: str,
    current_user: User = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    try:
        return cancel_order(session=session, user=current_user, order_id=order_id)
    except CommerceError as exc:
        _raise_http(exc)
