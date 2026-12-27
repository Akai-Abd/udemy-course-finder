"""
Tests for the store module — database persistence logic.
"""

import pytest
from unittest.mock import MagicMock, patch, AsyncMock
from datetime import datetime

from src.models import ScrapedCourse, ScrapeResult


class TestScrapeResult:
    """Tests for the ScrapeResult dataclass."""

    def test_mark_finished(self):
        """Should set finished_at, status, and optional message."""
        result = ScrapeResult(provider_name="Test Provider")
        assert result.finished_at is None

        result.mark_finished("SUCCESS", "Completed OK")

        assert result.finished_at is not None
        assert result.status == "SUCCESS"
        assert result.message == "Completed OK"

    def test_mark_finished_failure(self):
        """Should record failure status."""
        result = ScrapeResult(provider_name="Test Provider")
        result.mark_finished("FAILED", "Connection timeout")

        assert result.status == "FAILED"
        assert result.message == "Connection timeout"

    def test_duration_seconds(self):
        """Should calculate duration when finished."""
        result = ScrapeResult(provider_name="Test Provider")
        result.started_at = datetime(2026, 1, 1, 0, 0, 0)
        result.finished_at = datetime(2026, 1, 1, 0, 0, 30)

        assert result.duration_seconds == 30.0

    def test_duration_none_when_not_finished(self):
        """Should return None when not yet finished."""
        result = ScrapeResult(provider_name="Test Provider")
        assert result.duration_seconds is None

    def test_default_values(self):
        """Should have sensible defaults."""
        result = ScrapeResult(provider_name="Test Provider")

        assert result.status == "SUCCESS"
        assert result.courses_found == 0
        assert result.courses_accepted == 0
        assert result.courses_rejected == 0
        assert result.courses == []


class TestScrapedCourseStore:
    """Tests for ScrapedCourse model validation used before storing."""

    def test_has_required_fields_complete(self):
        """Course with title and URL should pass validation."""
        course = ScrapedCourse(
            title="Python Bootcamp",
            udemy_url="https://www.udemy.com/course/python-bootcamp/",
            coupon_url="https://www.udemy.com/course/python-bootcamp/?couponCode=FREE",
            provider_name="Test Provider",
        )
        assert course.has_required_fields() is True

    def test_has_required_fields_missing_title(self):
        """Course without title should fail."""
        course = ScrapedCourse(
            title="",
            udemy_url="https://www.udemy.com/course/test/",
        )
        assert course.has_required_fields() is False

    def test_has_required_fields_missing_url(self):
        """Course without any URL should fail."""
        course = ScrapedCourse(
            title="Good Title",
            udemy_url="",
            coupon_url="",
        )
        assert course.has_required_fields() is False

    def test_has_required_fields_coupon_only(self):
        """Course with only coupon URL should pass."""
        course = ScrapedCourse(
            title="Good Title",
            coupon_url="https://www.udemy.com/course/test/?couponCode=FREE",
        )
        assert course.has_required_fields() is True

    def test_metadata_richness_empty(self):
        """Minimal course should have 0 richness."""
        course = ScrapedCourse(title="Basic Course", udemy_url="https://udemy.com/course/basic/")
        assert course.metadata_richness() == 0

    def test_metadata_richness_full(self):
        """Course with all metadata should have high richness."""
        course = ScrapedCourse(
            title="Full Course",
            udemy_url="https://udemy.com/course/full/",
            udemy_course_id="full-course",
            description="A comprehensive course",
            thumbnail_url="https://img.udemy.com/course.jpg",
            rating=4.5,
            instructor="Dr. Test",
            category="Development",
            price_original=99.99,
            expires_at=datetime(2026, 12, 31),
        )
        richness = course.metadata_richness()
        # description=2, thumbnail=1, rating=1, instructor=1, category=1,
        # price=1, expires=1, course_id=2 = 10
        assert richness == 10

    def test_metadata_richness_partial(self):
        """Course with some metadata should have partial richness."""
        course = ScrapedCourse(
            title="Partial Course",
            udemy_url="https://udemy.com/course/partial/",
            rating=4.0,
            category="IT",
        )
        # rating=1, category=1 = 2
        assert course.metadata_richness() == 2


class TestUpsertLogic:
    """Tests for the upsert/dedup decision logic used in store."""

    def test_richer_course_wins_dedup(self):
        """When deduplicating, the course with higher richness should win."""
        existing = ScrapedCourse(
            title="Python Bootcamp",
            udemy_url="https://www.udemy.com/course/python/",
            provider_name="Provider A",
        )

        incoming = ScrapedCourse(
            title="Python Bootcamp",
            udemy_url="https://www.udemy.com/course/python/",
            provider_name="Provider B",
            description="Full description here",
            rating=4.5,
            instructor="Test Author",
        )

        assert incoming.metadata_richness() > existing.metadata_richness()

    def test_same_url_dedup_detected(self):
        """Two courses with the same udemy_url should be considered duplicates."""
        course_a = ScrapedCourse(
            title="Course A",
            udemy_url="https://www.udemy.com/course/python-bootcamp/",
            provider_name="Provider A",
        )
        course_b = ScrapedCourse(
            title="Course B (Same URL)",
            udemy_url="https://www.udemy.com/course/python-bootcamp/",
            provider_name="Provider B",
        )

        assert course_a.udemy_url == course_b.udemy_url


class TestSqliteAndProxyFixes:
    """Regression tests for SQLite query rewriting, new-course counting, and proxy redaction."""

    def test_prepare_sqlite_query_preserves_param_order_with_uuid(self):
        from src.db import Database

        query, params = Database._prepare_sqlite_query(
            "INSERT INTO t (a, id, b) VALUES (%s, gen_random_uuid(), %s)",
            ("first", "second"),
        )
        assert query == "INSERT INTO t (a, id, b) VALUES (?, ?, ?)"
        assert params[0] == "first"
        assert len(params[1]) == 36
        assert params[2] == "second"

    def test_execute_many_rewrites_now_for_sqlite(self, tmp_path):
        from src.db import Database

        db_file = tmp_path / "test.db"
        db = Database(f"file:{db_file}")
        db.connect()
        db.execute("CREATE TABLE items (id TEXT PRIMARY KEY, updated_at TEXT)")
        db.execute("INSERT INTO items (id, updated_at) VALUES (%s, 'old')", ("1",))

        db.execute_many(
            "UPDATE items SET updated_at = NOW() WHERE id = %s",
            [("1",)],
        )
        row = db.execute_one("SELECT updated_at FROM items WHERE id = %s", ("1",))
        assert row is not None
        assert row["updated_at"] != "old"

    def test_is_sqlite_does_not_match_postgres_password(self):
        from src.db import Database

        db = Database("postgresql://user:sqlitepass@localhost:5432/appdb")
        assert db._is_sqlite is False

    def test_count_new_courses_ignores_existing(self):
        from src.pipeline.store import count_new_courses

        fake_db = MagicMock()
        fake_db.execute.return_value = [{"udemy_course_id": "existing-1"}]
        courses = [
            ScrapedCourse(title="Old", udemy_course_id="existing-1", udemy_url="https://udemy.com/course/old/"),
            ScrapedCourse(title="New", udemy_course_id="new-2", udemy_url="https://udemy.com/course/new/"),
        ]
        assert count_new_courses(fake_db, courses) == 1

    def test_redact_proxy_strips_credentials(self):
        from src.utils.http_client import _redact_proxy

        assert _redact_proxy("http://alice:secret@proxy.example.com:8080") == "http://proxy.example.com:8080"
        assert _redact_proxy(None) == "direct"

    def test_store_courses_preserves_real_thumbnail_against_placeholder_on_sqlite(self, tmp_path):
        from src.db import Database
        from src.pipeline.store import store_courses

        db_file = tmp_path / "thumb.db"
        db = Database(f"file:{db_file}")
        db.connect()
        db.execute("CREATE TABLE providers (id TEXT PRIMARY KEY, name TEXT UNIQUE)")
        db.execute("CREATE TABLE categories (id TEXT PRIMARY KEY, slug TEXT UNIQUE)")
        db.execute(
            """
            CREATE TABLE courses (
                id TEXT PRIMARY KEY,
                title TEXT,
                description TEXT,
                udemy_url TEXT,
                udemy_course_id TEXT UNIQUE,
                category_id TEXT,
                language TEXT,
                thumbnail_url TEXT,
                rating REAL,
                instructor TEXT,
                price_original REAL,
                created_at TEXT,
                updated_at TEXT
            )
            """
        )
        db.execute(
            """
            CREATE TABLE coupon_sources (
                id TEXT PRIMARY KEY,
                course_id TEXT,
                provider_id TEXT,
                coupon_url TEXT,
                is_free INTEGER,
                expires_at TEXT,
                first_seen_at TEXT,
                last_verified_at TEXT,
                is_active INTEGER,
                created_at TEXT,
                updated_at TEXT,
                UNIQUE(course_id, provider_id)
            )
            """
        )
        db.execute("INSERT INTO providers (id, name) VALUES (%s, %s)", ("prov-1", "TestProv"))

        real_thumb = "https://img-c.udemycdn.com/course/480x270/123.jpg"
        placeholder_thumb = "https://couponami.com/wp-content/uploads/placeholder.jpg"

        course1 = ScrapedCourse(
            title="Python Course",
            udemy_url="https://www.udemy.com/course/python-test/",
            coupon_url="https://www.udemy.com/course/python-test/?couponCode=FREE",
            udemy_course_id="python-test",
            thumbnail_url=real_thumb,
        )
        store_courses(db, [course1], "TestProv")

        course2 = ScrapedCourse(
            title="Python Course",
            udemy_url="https://www.udemy.com/course/python-test/",
            coupon_url="https://www.udemy.com/course/python-test/?couponCode=FREE2",
            udemy_course_id="python-test",
            thumbnail_url=placeholder_thumb,
        )
        store_courses(db, [course2], "TestProv")

        row = db.execute_one(
            "SELECT thumbnail_url FROM courses WHERE udemy_course_id = %s",
            ("python-test",),
        )
        assert row is not None
        assert row["thumbnail_url"] == real_thumb

    def test_notify_new_courses_digest_sends_single_alert_per_user(self):
        from src.pipeline.store import notify_new_courses_digest

        fake_db = MagicMock()
        fake_db.execute.return_value = [{"id": "u1"}, {"id": "u2"}]

        created = notify_new_courses_digest(
            fake_db, {"Real Discount": 4, "Courson": 2, "EmptyProv": 0}
        )

        assert created == 2
        # 1 SELECT users + 2 INSERT notifications (one per user, not per provider)
        assert fake_db.execute.call_count == 3
        first_insert_params = fake_db.execute.call_args_list[1][0][1]
        assert "6 new free course(s)" in first_insert_params[2]
        assert "Real Discount: 4" in first_insert_params[2]
        assert "Courson: 2" in first_insert_params[2]

    def test_create_expiring_soon_notifications_deduplicates_on_sqlite(self, tmp_path):
        import json
        from datetime import datetime, timedelta, timezone
        from src.db import Database
        from src.pipeline.store import create_expiring_soon_notifications

        db_file = tmp_path / "expiring.db"
        db = Database(f"file:{db_file}")
        db.connect()
        db.execute("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT)")
        db.execute(
            "CREATE TABLE notification_preferences (id TEXT PRIMARY KEY, user_id TEXT UNIQUE, on_new_courses INTEGER, on_expiring_soon INTEGER)"
        )
        db.execute("CREATE TABLE courses (id TEXT PRIMARY KEY, title TEXT)")
        db.execute(
            "CREATE TABLE coupon_sources (id TEXT PRIMARY KEY, course_id TEXT, is_active INTEGER, is_free INTEGER, expires_at TEXT)"
        )
        db.execute("CREATE TABLE favorites (id TEXT PRIMARY KEY, user_id TEXT, course_id TEXT)")
        db.execute(
            "CREATE TABLE notifications (id TEXT PRIMARY KEY, user_id TEXT, type TEXT, title TEXT, message TEXT, metadata TEXT, is_read INTEGER, created_at TEXT)"
        )

        soon = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()
        db.execute("INSERT INTO users (id, email) VALUES (%s, %s)", ("u1", "a@b.com"))
        db.execute("INSERT INTO courses (id, title) VALUES (%s, %s)", ("c1", "AWS Bootcamp"))
        db.execute(
            "INSERT INTO coupon_sources (id, course_id, is_active, is_free, expires_at) VALUES (%s, %s, 1, 1, %s)",
            ("cs1", "c1", soon),
        )
        db.execute("INSERT INTO favorites (id, user_id, course_id) VALUES (%s, %s, %s)", ("f1", "u1", "c1"))

        first = create_expiring_soon_notifications(db, hours_threshold=6)
        second = create_expiring_soon_notifications(db, hours_threshold=6)

        assert first == 1
        assert second == 0
        rows = db.execute("SELECT metadata FROM notifications WHERE user_id = %s", ("u1",))
        assert len(rows) == 1
        assert json.loads(rows[0]["metadata"])["courseId"] == "c1"
