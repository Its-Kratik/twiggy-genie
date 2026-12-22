"""Authentication, password hashing, city coordinates, and auth/eval endpoints."""

import hashlib
import hmac
import secrets
import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, status
from pydantic import BaseModel, Field
from sqlmodel import Session, select

from app.db import get_session
from app.models import AuthToken, DietType, User

CITY_CENTERS: dict[str, tuple[str, float, float]] = {
    "bengaluru": ("Bengaluru", 12.9716, 77.5946),
    "mumbai": ("Mumbai", 19.0760, 72.8777),
    "delhi": ("Delhi", 28.6139, 77.2090),
    "hyderabad": ("Hyderabad", 17.3850, 78.4867),
    "chennai": ("Chennai", 13.0827, 80.2707),
    "pune": ("Pune", 18.5204, 73.8567),
}

SCRYPT_N = 2**14
SCRYPT_R = 8
SCRYPT_P = 1
SCRYPT_DKLEN = 64

auth_router = APIRouter(prefix="/api", tags=["auth"])


def hash_password(password: str) -> str:
    """Hash a password using hashlib.scrypt with a random 16-byte per-user salt."""
    salt = secrets.token_bytes(16)
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=SCRYPT_N,
        r=SCRYPT_R,
        p=SCRYPT_P,
        dklen=SCRYPT_DKLEN,
    )
    return f"{salt.hex()}:{derived.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    """Verify a plaintext password against a stored salt:hash scrypt digest."""
    try:
        salt_hex, hash_hex = stored_hash.split(":", 1)
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(hash_hex)
    except ValueError:
        return False

    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=SCRYPT_N,
        r=SCRYPT_R,
        p=SCRYPT_P,
        dklen=len(expected),
    )
    return hmac.compare_digest(derived, expected)


def resolve_city_and_coords(
    city: str,
    lat: float | None = None,
    lng: float | None = None,
) -> tuple[str, float, float]:
    """Normalize city name and fill missing lat/lng from city-center defaults."""
    key = city.strip().lower()
    if key in CITY_CENTERS:
        canonical_city, default_lat, default_lng = CITY_CENTERS[key]
        return (
            canonical_city,
            default_lat if lat is None else lat,
            default_lng if lng is None else lng,
        )
    if lat is not None and lng is not None:
        return city.strip(), lat, lng
    supported = ", ".join(name for name, _, _ in CITY_CENTERS.values())
    raise HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        detail=f"Unsupported city '{city}'. Supported cities: {supported}.",
    )


def normalize_allergens(allergens: list[str]) -> list[str]:
    """Normalize allergen entries to deduplicated lowercase strings."""
    seen: set[str] = set()
    normalized: list[str] = []
    for item in allergens:
        cleaned = item.strip().lower()
        if cleaned and cleaned not in seen:
            seen.add(cleaned)
            normalized.append(cleaned)
    return normalized


def _issue_token(session: Session, user_id: int) -> str:
    """Create and persist a fresh bearer token for the given user."""
    token_value = secrets.token_urlsafe(32)
    session.add(AuthToken(token=token_value, user_id=user_id))
    session.commit()
    return token_value


class SignupRequest(BaseModel):
    email: str = Field(min_length=3)
    password: str = Field(min_length=1)
    address: str = ""
    city: str = "Bengaluru"
    lat: float | None = None
    lng: float | None = None
    diet: DietType = "veg"
    allergens: list[str] = Field(default_factory=list)
    budget: int = Field(default=500, gt=0)


class LoginRequest(BaseModel):
    email: str
    password: str


class EvalTokenRequest(BaseModel):
    diet: DietType
    allergens: list[str] = Field(default_factory=list)
    city: str
    budget: int = Field(default=500, gt=0)


class UpdateProfileRequest(BaseModel):
    city: str | None = None
    address: str | None = None
    diet: DietType | None = None
    allergens: list[str] | None = None
    budget: int | None = Field(default=None, gt=0)


class UserPublic(BaseModel):
    id: int
    email: str
    address: str
    city: str
    lat: float
    lng: float
    diet: str
    allergens: list[str]
    budget: int
    created_at: datetime


class AuthResponse(BaseModel):
    token: str
    user: UserPublic


class EvalTokenResponse(BaseModel):
    token: str


def _to_user_public(user: User) -> UserPublic:
    assert user.id is not None
    return UserPublic(
        id=user.id,
        email=user.email,
        address=user.address,
        city=user.city,
        lat=user.lat,
        lng=user.lng,
        diet=user.diet,
        allergens=user.allergens,
        budget=user.budget,
        created_at=user.created_at,
    )


def get_user_by_token(session: Session, token: str) -> User | None:
    """Look up a user by raw bearer token string; return None if invalid or missing."""
    cleaned = token.strip()
    if not cleaned:
        return None
    auth_token = session.get(AuthToken, cleaned)
    if auth_token is None:
        return None
    return session.get(User, auth_token.user_id)


def get_current_user(
    authorization: Annotated[str | None, Header()] = None,
    session: Session = Depends(get_session),
) -> User:
    """Resolve and return the authenticated user from a Bearer token."""
    if not authorization:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing Authorization header",
        )
    scheme, _, token_value = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token_value.strip():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid Authorization header format; expected Bearer <token>",
        )

    user = get_user_by_token(session, token_value)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired token",
        )
    return user


@auth_router.post("/auth/signup", response_model=AuthResponse, status_code=status.HTTP_201_CREATED)
def signup(payload: SignupRequest, session: Session = Depends(get_session)) -> AuthResponse:
    """Register a new user account and issue a bearer token."""
    email = payload.email.strip().lower()
    existing = session.exec(select(User).where(User.email == email)).first()
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists",
        )

    city, lat, lng = resolve_city_and_coords(payload.city, payload.lat, payload.lng)
    user = User(
        email=email,
        password_hash=hash_password(payload.password),
        address=payload.address.strip(),
        city=city,
        lat=lat,
        lng=lng,
        diet=payload.diet,
        allergens=normalize_allergens(payload.allergens),
        budget=payload.budget,
    )
    session.add(user)
    session.commit()
    session.refresh(user)

    assert user.id is not None
    token = _issue_token(session, user.id)
    return AuthResponse(token=token, user=_to_user_public(user))


@auth_router.post("/auth/login", response_model=AuthResponse)
def login(payload: LoginRequest, session: Session = Depends(get_session)) -> AuthResponse:
    """Authenticate an existing user and issue a bearer token."""
    email = payload.email.strip().lower()
    user = session.exec(select(User).where(User.email == email)).first()
    if user is None or not verify_password(payload.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
        )

    assert user.id is not None
    token = _issue_token(session, user.id)
    return AuthResponse(token=token, user=_to_user_public(user))


@auth_router.get("/auth/me", response_model=UserPublic)
def get_me(current_user: User = Depends(get_current_user)) -> UserPublic:
    """Return the authenticated user's profile."""
    return _to_user_public(current_user)


@auth_router.patch("/auth/me", response_model=UserPublic)
def update_me(
    payload: UpdateProfileRequest,
    current_user: User = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> UserPublic:
    """Update the authenticated user's saved profile fields."""
    if payload.city is not None:
        city, lat, lng = resolve_city_and_coords(payload.city)
        current_user.city = city
        current_user.lat = lat
        current_user.lng = lng
    if payload.address is not None:
        current_user.address = payload.address.strip()
    if payload.diet is not None:
        current_user.diet = payload.diet
    if payload.allergens is not None:
        current_user.allergens = normalize_allergens(payload.allergens)
    if payload.budget is not None:
        current_user.budget = payload.budget

    session.add(current_user)
    session.commit()
    session.refresh(current_user)
    return _to_user_public(current_user)


@auth_router.post("/eval/token", response_model=EvalTokenResponse, status_code=status.HTTP_201_CREATED)
def create_eval_token(
    payload: EvalTokenRequest,
    session: Session = Depends(get_session),
) -> EvalTokenResponse:
    """Create a fresh isolated evaluation user with the requested profile and return its token."""
    city, lat, lng = resolve_city_and_coords(payload.city)
    user = User(
        email=f"eval-{uuid.uuid4().hex}@twiggy.local",
        password_hash=hash_password(secrets.token_urlsafe(24)),
        address=f"{city} Center",
        city=city,
        lat=lat,
        lng=lng,
        diet=payload.diet,
        allergens=normalize_allergens(payload.allergens),
        budget=payload.budget,
    )
    session.add(user)
    session.commit()
    session.refresh(user)

    assert user.id is not None
    token = _issue_token(session, user.id)
    return EvalTokenResponse(token=token)
