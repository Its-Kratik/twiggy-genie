"""SQLModel database models for Twiggy Genie."""

from datetime import datetime, timezone
from typing import Any, Literal

from sqlalchemy import Column
from sqlalchemy.types import JSON
from sqlmodel import Field, SQLModel

DietType = Literal["veg", "jain", "eggetarian", "nonveg"]
VegType = Literal["veg", "egg", "nonveg"]


def utc_now() -> datetime:
    """Return the current timezone-aware UTC timestamp."""
    return datetime.now(timezone.utc)


class User(SQLModel, table=True):
    """Registered or evaluation user profile with dietary and budget preferences."""

    id: int | None = Field(default=None, primary_key=True)
    email: str = Field(unique=True, index=True)
    password_hash: str
    address: str = Field(default="")
    city: str
    lat: float
    lng: float
    diet: str
    allergens: list[str] = Field(default_factory=list, sa_column=Column(JSON, nullable=False))
    budget: int = Field(default=500)
    created_at: datetime = Field(default_factory=utc_now)


class AuthToken(SQLModel, table=True):
    """Bearer authentication token mapped to a user."""

    token: str = Field(primary_key=True)
    user_id: int = Field(foreign_key="user.id", index=True)
    created_at: datetime = Field(default_factory=utc_now)


class Restaurant(SQLModel, table=True):
    """Restaurant catalog record preserving canonical string IDs (R001-R120)."""

    id: str = Field(primary_key=True)
    name: str
    city: str = Field(index=True)
    cuisine: str
    description: str
    lat: float
    lng: float
    rating: float
    open_hours: str
    is_open: bool = Field(default=True)
    price_band: int


class Dish(SQLModel, table=True):
    """Menu item record preserving canonical string IDs (D0001-D3000)."""

    id: str = Field(primary_key=True)
    restaurant_id: str = Field(foreign_key="restaurant.id", index=True)
    name: str
    veg_type: str
    jain_friendly: bool
    spice_level: int = Field(ge=0, le=5)
    allergens: list[str] = Field(default_factory=list, sa_column=Column(JSON, nullable=False))
    price: int
    prep_minutes: int
    rating: float


class CartItem(SQLModel, table=True):
    """Active shopping cart line item for a user."""

    id: int | None = Field(default=None, primary_key=True)
    user_id: int = Field(foreign_key="user.id", index=True)
    restaurant_id: str = Field(foreign_key="restaurant.id")
    dish_id: str = Field(foreign_key="dish.id")
    quantity: int = Field(ge=1)


class OrderConfirmation(SQLModel, table=True):
    """Short-lived confirmation token snapshot before placing an order."""

    id: str = Field(primary_key=True)
    user_id: int = Field(foreign_key="user.id", index=True)
    restaurant_id: str
    items_snapshot: list[dict[str, Any]] = Field(
        default_factory=list,
        sa_column=Column(JSON, nullable=False),
    )
    total_amount: int
    requires_high_value_reconfirm: bool = Field(default=False)
    used: bool = Field(default=False)
    expires_at: datetime
    created_at: datetime = Field(default_factory=utc_now)


class Order(SQLModel, table=True):
    """Placed order record."""

    id: str = Field(primary_key=True)
    user_id: int = Field(foreign_key="user.id", index=True)
    restaurant_id: str = Field(foreign_key="restaurant.id")
    items: list[dict[str, Any]] = Field(
        default_factory=list,
        sa_column=Column(JSON, nullable=False),
    )
    total_amount: int
    delivery_address: str
    eta_minutes: int
    status: str = Field(default="PLACED")
    created_at: datetime = Field(default_factory=utc_now)
