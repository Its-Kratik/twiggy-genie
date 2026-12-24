"""Idempotent database seeder for Twiggy Genie restaurants and dishes."""

import json
import os
from pathlib import Path

from sqlmodel import Session, select

from app.db import engine, init_db
from app.models import Dish, Restaurant


def find_data_file(data_root: Path, filename: str) -> Path:
    """Recursively locate a dataset file under data_root."""
    matches = sorted(data_root.rglob(filename))
    if not matches:
        raise FileNotFoundError(f"Could not locate {filename} inside {data_root}")
    return matches[0]


def seed_database() -> tuple[int, int, int, int]:
    """Seed restaurants and dishes idempotently; returns (added_r, total_r, added_d, total_d)."""
    env_data_dir = (os.getenv("SEED_DATA_DIR") or "").strip()
    data_root = (
        Path(env_data_dir)
        if env_data_dir
        else Path(__file__).resolve().parent.parent / "data"
    )
    restaurants_path = find_data_file(data_root, "restaurants.json")
    dishes_path = find_data_file(data_root, "dishes.json")

    restaurants_data = json.loads(restaurants_path.read_text(encoding="utf-8"))
    dishes_data = json.loads(dishes_path.read_text(encoding="utf-8"))

    init_db()

    with Session(engine) as session:
        existing_restaurant_ids = set(session.exec(select(Restaurant.id)).all())
        new_restaurants = [
            Restaurant(
                id=row["id"],
                name=row["name"],
                city=row["city"],
                cuisine=row["cuisine"],
                description=row["description"],
                lat=row["lat"],
                lng=row["lng"],
                rating=row["rating"],
                open_hours=row["open_hours"],
                is_open=row["is_open"],
                price_band=row["price_band"],
            )
            for row in restaurants_data
            if row["id"] not in existing_restaurant_ids
        ]
        if new_restaurants:
            session.add_all(new_restaurants)
            session.commit()

        existing_dish_ids = set(session.exec(select(Dish.id)).all())
        new_dishes = [
            Dish(
                id=row["id"],
                restaurant_id=row["restaurant_id"],
                name=row["name"],
                veg_type=row["veg_type"],
                jain_friendly=row["jain_friendly"],
                spice_level=row["spice_level"],
                allergens=[a.strip().lower() for a in row.get("allergens", []) if a.strip()],
                price=row["price"],
                prep_minutes=row["prep_minutes"],
                rating=row["rating"],
            )
            for row in dishes_data
            if row["id"] not in existing_dish_ids
        ]
        if new_dishes:
            session.add_all(new_dishes)
            session.commit()

        total_restaurants = len(session.exec(select(Restaurant.id)).all())
        total_dishes = len(session.exec(select(Dish.id)).all())

    return len(new_restaurants), total_restaurants, len(new_dishes), total_dishes


if __name__ == "__main__":
    added_r, total_r, added_d, total_d = seed_database()
    print(
        f"Seeded restaurants: +{added_r} (total: {total_r}) | "
        f"Seeded dishes: +{added_d} (total: {total_d})"
    )
