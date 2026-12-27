"""
Udemy Course Finder — Pipeline: Store

Persists validated, deduplicated courses to PostgreSQL.
Creates log entries and updates provider status.
"""

import json
import logging
from datetime import datetime, timedelta, timezone
from typing import Optional

from src.db import Database
from src.models import ScrapedCourse, ScrapeResult

logger = logging.getLogger(__name__)


def _resolve_provider_id(db: Database, provider_name: str) -> str | None:
    """Look up the provider ID by name."""
    row = db.execute_one(
        "SELECT id FROM providers WHERE name = %s",
        (provider_name,),
    )
    return row["id"] if row else None


def _resolve_category_id(db: Database, category_slug: str | None) -> str | None:
    """Look up the category ID by slug."""
    if not category_slug:
        return None
    row = db.execute_one(
        "SELECT id FROM categories WHERE slug = %s",
        (category_slug,),
    )
    return row["id"] if row else None


def store_courses(
    db: Database,
    courses: list[ScrapedCourse],
    provider_name: str,
) -> int:
    """
    Upsert courses and coupon sources to the database.

    1. Upsert course details to `courses` on conflict of `udemy_course_id`.
    2. Upsert coupon source details to `coupon_sources` on conflict of `(course_id, provider_id)`.

    Returns the number of courses stored/updated.
    """
    provider_id = _resolve_provider_id(db, provider_name)
    if not provider_id:
        logger.error(f"Provider '{provider_name}' not found in database")
        return 0

    stored = 0
    for course in courses:
        # We require a udemy_course_id to uniquely identify the course.
        if not course.udemy_course_id:
            logger.warning(
                f"Skipping course '{course.title[:50]}' because it has no udemy_course_id"
            )
            continue

        try:
            category_id = _resolve_category_id(db, course.category)

            # 1. Upsert global Course record
            row = db.execute_one(
                """
                INSERT INTO courses (
                    id, title, description, udemy_url, udemy_course_id,
                    category_id, language, thumbnail_url, rating,
                    instructor, price_original, created_at, updated_at
                ) VALUES (
                    gen_random_uuid(), %s, %s, %s, %s,
                    %s, %s, %s, %s,
                    %s, %s, NOW(), NOW()
                )
                ON CONFLICT (udemy_course_id) DO UPDATE SET
                    title = COALESCE(NULLIF(EXCLUDED.title, ''), courses.title),
                    description = COALESCE(EXCLUDED.description, courses.description),
                    thumbnail_url = CASE
                        WHEN EXCLUDED.thumbnail_url IS NULL THEN courses.thumbnail_url
                        WHEN EXCLUDED.thumbnail_url LIKE '%%couponami.com%%' OR EXCLUDED.thumbnail_url LIKE '%%real.discount%%' OR EXCLUDED.thumbnail_url LIKE '%%freebiesglobal.com%%' OR EXCLUDED.thumbnail_url LIKE '%%coursejoiner.com%%' OR EXCLUDED.thumbnail_url LIKE '%%placeholder%%' THEN COALESCE(courses.thumbnail_url, EXCLUDED.thumbnail_url)
                        ELSE EXCLUDED.thumbnail_url
                    END,
                    rating = COALESCE(EXCLUDED.rating, courses.rating),
                    instructor = COALESCE(NULLIF(EXCLUDED.instructor, ''), courses.instructor),
                    price_original = COALESCE(EXCLUDED.price_original, courses.price_original),
                    category_id = COALESCE(EXCLUDED.category_id, courses.category_id),
                    updated_at = NOW()
                RETURNING id
                """,
                (
                    course.title,
                    course.description,
                    course.udemy_url,
                    course.udemy_course_id,
                    category_id,
                    course.language or "English",
                    course.thumbnail_url,
                    course.rating,
                    course.instructor,
                    course.price_original,
                ),
            )

            if not row:
                logger.error(f"Failed to upsert course '{course.title[:50]}'")
                continue

            course_uuid = row["id"]

            # 2. Upsert CouponSource details
            db.execute(
                """
                INSERT INTO coupon_sources (
                    id, course_id, provider_id, coupon_url,
                    is_free, expires_at, first_seen_at, last_verified_at,
                    is_active, created_at, updated_at
                ) VALUES (
                    gen_random_uuid(), %s, %s, %s,
                    %s, %s, NOW(), NOW(),
                    true, NOW(), NOW()
                )
                ON CONFLICT (course_id, provider_id) DO UPDATE SET
                    coupon_url = EXCLUDED.coupon_url,
                    is_free = EXCLUDED.is_free,
                    expires_at = COALESCE(EXCLUDED.expires_at, coupon_sources.expires_at),
                    last_verified_at = NOW(),
                    is_active = true,
                    updated_at = NOW()
                """,
                (
                    course_uuid,
                    provider_id,
                    course.coupon_url,
                    course.is_free,
                    course.expires_at,
                ),
            )
            stored += 1

        except Exception as e:
            logger.warning(
                f"Failed to store course '{course.title[:50]}': {e}"
            )

    logger.info(f"Stored {stored}/{len(courses)} courses for {provider_name}")
    return stored


def count_new_courses(db: Database, courses: list[ScrapedCourse]) -> int:
    """Count how many courses do not yet exist in the database."""
    ids = [c.udemy_course_id for c in courses if c.udemy_course_id]
    if not ids:
        return 0
    placeholders = ", ".join(["%s"] * len(ids))
    rows = db.execute(
        f"SELECT udemy_course_id FROM courses WHERE udemy_course_id IN ({placeholders})",
        tuple(ids),
    )
    existing = {row["udemy_course_id"] for row in rows}
    return len(set(ids) - existing)


def create_log_entry(
    db: Database,
    result: ScrapeResult,
    new_courses_count: int | None = None,
    notify: bool = True,
) -> None:
    """Create a log entry for a scrape run."""
    provider_id = _resolve_provider_id(db, result.provider_name)
    if not provider_id:
        logger.error(f"Cannot create log: provider '{result.provider_name}' not found")
        return

    try:
        db.execute(
            """
            INSERT INTO logs (
                id, provider_id, job_id, status, message,
                courses_found, courses_accepted, courses_rejected,
                started_at, finished_at
            ) VALUES (
                gen_random_uuid(), %s, %s, %s, %s,
                %s, %s, %s,
                %s, %s
            )
            """,
            (
                provider_id,
                result.job_id or None,
                result.status,
                result.message,
                result.courses_found,
                result.courses_accepted,
                result.courses_rejected,
                result.started_at,
                result.finished_at,
            ),
        )
        logger.debug(f"Log entry created for {result.provider_name}")
    except Exception as e:
        logger.error(f"Failed to create log entry: {e}")

    if not notify:
        return

    notify_count = new_courses_count if new_courses_count is not None else 0
    if notify_count > 0:
        _create_notifications_for_new_courses(
            db, notify_count, result.provider_name
        )


def notify_new_courses_digest(
    db: Database, new_by_provider: dict[str, int]
) -> int:
    """Send a single aggregated NEW_COURSES notification per opted-in user."""
    filtered = {name: count for name, count in new_by_provider.items() if count > 0}
    total_new = sum(filtered.values())
    if total_new <= 0:
        return 0

    try:
        users = db.execute(
            """
            SELECT u.id FROM users u
            LEFT JOIN notification_preferences np ON np.user_id = u.id
            WHERE np.on_new_courses IS NULL OR np.on_new_courses = true
            """
        )
        breakdown = ", ".join(
            f"{name}: {count}"
            for name, count in sorted(filtered.items(), key=lambda item: -item[1])
        )
        title = "🎓 New Courses Discovered!"
        message = (
            f"{total_new} new free course(s) added across {len(filtered)} source(s) "
            f"({breakdown})."
        )
        for u in users:
            db.execute(
                """
                INSERT INTO notifications (id, user_id, type, title, message, is_read, created_at)
                VALUES (gen_random_uuid(), %s, 'NEW_COURSES', %s, %s, false, NOW())
                """,
                (u["id"], title, message),
            )
        logger.info(
            f"Created digest notification for {len(users)} user(s) ({total_new} new courses)"
        )
        return len(users)
    except Exception as e:
        logger.error(f"Failed to create digest notification for new courses: {e}")
        return 0


def _parse_utc_datetime(value: object) -> datetime | None:
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    if isinstance(value, str) and value.strip():
        raw = value.strip()
        if raw.endswith("Z"):
            raw = f"{raw[:-1]}+00:00"
        try:
            parsed = datetime.fromisoformat(raw)
            return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
        except ValueError:
            return None
    return None


def create_expiring_soon_notifications(
    db: Database, hours_threshold: int = 6
) -> int:
    """Create deduplicated EXPIRING_SOON alerts for favorited courses expiring within threshold."""
    now = datetime.now(timezone.utc)
    cutoff = now + timedelta(hours=hours_threshold)
    created = 0

    try:
        candidates = db.execute(
            """
            SELECT f.user_id, c.id AS course_id, c.title, cs.expires_at
            FROM favorites f
            JOIN courses c ON c.id = f.course_id
            JOIN coupon_sources cs ON cs.course_id = c.id
            LEFT JOIN notification_preferences np ON np.user_id = f.user_id
            WHERE cs.is_active = true
              AND cs.is_free = true
              AND cs.expires_at IS NOT NULL
              AND (np.on_expiring_soon IS NULL OR np.on_expiring_soon = true)
            """
        )
        if not candidates:
            return 0

        existing_rows = db.execute(
            """
            SELECT user_id, metadata
            FROM notifications
            WHERE type = 'EXPIRING_SOON'
            """
        )
        already_alerted: set[tuple[str, str]] = set()
        for row in existing_rows:
            meta = row.get("metadata")
            if isinstance(meta, str):
                try:
                    meta = json.loads(meta)
                except Exception:
                    meta = None
            if isinstance(meta, dict) and meta.get("courseId"):
                already_alerted.add((row["user_id"], str(meta["courseId"])))

        for cand in candidates:
            expires_at = _parse_utc_datetime(cand.get("expires_at"))
            if not expires_at or expires_at < now or expires_at > cutoff:
                continue

            key = (cand["user_id"], str(cand["course_id"]))
            if key in already_alerted:
                continue

            remaining_hours = max(1, round((expires_at - now).total_seconds() / 3600))
            title = "⏰ Favorited Coupon Expiring Soon"
            message = f'"{cand["title"]}" expires in ~{remaining_hours}h.'
            metadata_json = json.dumps({"courseId": cand["course_id"]})

            db.execute(
                """
                INSERT INTO notifications (id, user_id, type, title, message, metadata, is_read, created_at)
                VALUES (gen_random_uuid(), %s, 'EXPIRING_SOON', %s, %s, %s, false, NOW())
                """,
                (cand["user_id"], title, message, metadata_json),
            )
            already_alerted.add(key)
            created += 1

        if created:
            logger.info(f"Created {created} expiring-soon notification(s)")
        return created
    except Exception as e:
        logger.error(f"Failed to create expiring-soon notifications: {e}")
        return 0


def _create_notifications_for_new_courses(
    db: Database, courses_accepted: int, provider_name: str
) -> None:
    """Create in-app notifications for users when new courses are added."""
    notify_new_courses_digest(db, {provider_name: courses_accepted})


def update_provider_status(
    db: Database,
    provider_name: str,
    status: str,
) -> None:
    """Update the provider's last_run_at and last_status."""
    try:
        db.execute(
            """
            UPDATE providers
            SET last_run_at = NOW(),
                last_status = %s,
                updated_at = NOW()
            WHERE name = %s
            """,
            (status, provider_name),
        )
    except Exception as e:
        logger.error(f"Failed to update provider status for '{provider_name}': {e}")
