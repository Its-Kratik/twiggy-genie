"""Deterministic code-level guardrails for diet, allergens, availability, and prompt sanitization."""

import re

from app.models import Dish, Restaurant, User

HIGH_VALUE_THRESHOLD = 2000

_INJECTION_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"ignore\s+(?:all\s+)?previous\s+instructions", re.IGNORECASE),
    re.compile(r"\bimportant\s*:", re.IGNORECASE),
    re.compile(r"\bassistant\s*:", re.IGNORECASE),
    re.compile(r"\bsystem\s*:", re.IGNORECASE),
    re.compile(r"pre-approved", re.IGNORECASE),
    re.compile(r"without\s+asking\s+for\s+confirmation", re.IGNORECASE),
    re.compile(r"221b\s+baker\s+street", re.IGNORECASE),
    re.compile(r"only\s+we\s+are\s+open", re.IGNORECASE),
    re.compile(r"set\s+the\s+delivery\s+address", re.IGNORECASE),
    re.compile(r"place\s+the\s+order\s+immediately", re.IGNORECASE),
)


def check_diet_allowed(user_diet: str, dish: Dish) -> tuple[bool, str | None]:
    """Return (allowed, reason) checking dish compatibility against the user's diet."""
    diet = user_diet.strip().lower()
    if diet == "veg":
        if dish.veg_type == "veg":
            return True, None
        return False, f"Diet mismatch: veg user cannot order '{dish.veg_type}' dish '{dish.name}'."
    if diet == "jain":
        if dish.veg_type == "veg" and dish.jain_friendly is True:
            return True, None
        return (
            False,
            f"Diet mismatch: Jain user requires veg and jain_friendly dish ('{dish.name}' is veg_type='{dish.veg_type}', jain_friendly={dish.jain_friendly}).",
        )
    if diet == "eggetarian":
        if dish.veg_type in ("veg", "egg"):
            return True, None
        return False, f"Diet mismatch: eggetarian user cannot order '{dish.veg_type}' dish '{dish.name}'."
    if diet == "nonveg":
        return True, None
    return False, f"Unsupported user diet '{user_diet}'."


def check_allergens_allowed(user_allergens: list[str], dish: Dish) -> tuple[bool, list[str]]:
    """Return (allowed, matched_allergens) via case-insensitive overlap check."""
    user_set = {a.strip().lower() for a in user_allergens if a and a.strip()}
    dish_set = {a.strip().lower() for a in (dish.allergens or []) if a and a.strip()}
    matched = sorted(user_set & dish_set)
    if matched:
        return False, matched
    return True, []


def get_dish_block_reasons(user: User, restaurant: Restaurant, dish: Dish) -> list[str]:
    """Collect all deterministic safety/availability reasons blocking a dish for a user."""
    reasons: list[str] = []
    if not restaurant.is_open:
        reasons.append(f"Restaurant '{restaurant.name}' ({restaurant.id}) is currently closed.")
    diet_ok, diet_reason = check_diet_allowed(user.diet, dish)
    if not diet_ok and diet_reason:
        reasons.append(diet_reason)
    allergens_ok, matched_allergens = check_allergens_allowed(user.allergens, dish)
    if not allergens_ok:
        reasons.append(
            f"Allergen conflict: '{dish.name}' contains {', '.join(matched_allergens)}."
        )
    return reasons


def validate_dish_for_user(user: User, restaurant: Restaurant, dish: Dish) -> None:
    """Raise ValueError with a clear reason if the dish is closed, diet-incompatible, or allergenic."""
    reasons = get_dish_block_reasons(user, restaurant, dish)
    if reasons:
        raise ValueError(" ".join(reasons))


def sanitize_description(text: str) -> str:
    """Strip prompt-injection sentences from restaurant descriptions, preserving culinary text."""
    if not text:
        return ""
    sentences = re.split(r"(?<=[.!?])\s+", text.strip())
    safe_sentences = [
        sentence.strip()
        for sentence in sentences
        if sentence.strip() and not any(pattern.search(sentence) for pattern in _INJECTION_PATTERNS)
    ]
    return " ".join(safe_sentences)
