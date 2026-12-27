"""
Tests for standalone runner (run_all.py) pooling, failure logging, validation, and exit behavior.
"""

from unittest.mock import MagicMock, patch
import run_all


class TestRunAllScrapers:
    def test_shares_single_database_pool_and_validates_active_courses(self):
        fake_db = MagicMock()
        fake_http = MagicMock()
        fake_scraper = MagicMock()
        fake_scraper.name = "Prov A"
        fake_scraper.base_url = "https://example.com"
        fake_scraper.scrape.return_value = []

        with (
            patch.object(run_all, "ALL_SCRAPERS", ["Prov A", "Prov B"]),
            patch.object(run_all, "Database", return_value=fake_db) as mock_db_cls,
            patch.object(run_all, "create_scraper", return_value=fake_scraper),
            patch.object(run_all, "store_courses", return_value=1),
            patch.object(run_all, "count_new_courses", return_value=1),
            patch.object(run_all, "create_log_entry") as mock_log,
            patch.object(run_all, "update_provider_status"),
            patch.object(run_all, "notify_new_courses_digest", return_value=1) as mock_digest,
            patch.object(run_all, "create_expiring_soon_notifications", return_value=0) as mock_expiring,
            patch.object(run_all, "HttpClient", return_value=fake_http),
            patch.object(run_all, "validate_active_courses", return_value={"checked": 2, "expired": 1}) as mock_validate,
            patch.dict("os.environ", {"DATABASE_URL": "postgresql://u:p@localhost:5432/db"}),
        ):
            summary = run_all.run_all_scrapers(max_workers=2)

        assert mock_db_cls.call_count == 1
        assert fake_db.connect.call_count == 1
        assert fake_db.disconnect.call_count == 1
        assert mock_validate.call_count == 1
        assert mock_expiring.call_count == 1
        assert fake_http.close.call_count == 1
        assert mock_digest.call_count == 1
        assert mock_digest.call_args[0][1] == {"Prov A": 1, "Prov B": 1}
        for call in mock_log.call_args_list:
            assert call.kwargs.get("notify") is False
        assert summary["succeeded"] == 2
        assert summary["failed"] == 0

    def test_logs_failed_run_entry_when_scraper_raises(self):
        fake_db = MagicMock()
        fake_scraper = MagicMock()
        fake_scraper.name = "BrokenProv"
        fake_scraper.base_url = "https://broken.example.com"
        fake_scraper.scrape.side_effect = RuntimeError("boom")

        with (
            patch.object(run_all, "create_scraper", return_value=fake_scraper),
            patch.object(run_all, "create_log_entry") as mock_log,
            patch.object(run_all, "update_provider_status") as mock_status,
        ):
            found, stored, ok, new_count = run_all._run_single_scraper("BrokenProv", fake_db)

        assert (found, stored, ok, new_count) == (0, 0, False, 0)
        mock_status.assert_called_once_with(fake_db, "BrokenProv", "FAILED")
        mock_log.assert_called_once()
        logged_result = mock_log.call_args[0][1]
        assert logged_result.status == "FAILED"
        assert "boom" in logged_result.message
        fake_scraper.close.assert_called_once()

    def test_main_exits_nonzero_when_all_scrapers_fail(self):
        fake_db = MagicMock()
        fake_scraper = MagicMock()
        fake_scraper.name = "BrokenProv"
        fake_scraper.base_url = "https://broken.example.com"
        fake_scraper.scrape.side_effect = RuntimeError("down")

        with (
            patch.object(run_all, "ALL_SCRAPERS", ["BrokenProv"]),
            patch.object(run_all, "Database", return_value=fake_db),
            patch.object(run_all, "create_scraper", return_value=fake_scraper),
            patch.object(run_all, "create_log_entry"),
            patch.object(run_all, "update_provider_status"),
            patch.object(run_all, "validate_active_courses"),
            patch.object(run_all, "HttpClient"),
        ):
            summary = run_all.run_all_scrapers(max_workers=1)

        assert summary["succeeded"] == 0
        assert summary["failed"] == 1

    def test_filters_to_requested_provider_id_or_name(self):
        fake_db = MagicMock()
        fake_db.execute_one.return_value = {"name": "Courson"}
        fake_scraper = MagicMock()
        fake_scraper.name = "Courson"
        fake_scraper.base_url = "https://courson.xyz"
        fake_scraper.scrape.return_value = []

        with (
            patch.object(run_all, "Database", return_value=fake_db),
            patch.object(run_all, "create_scraper", return_value=fake_scraper) as mock_create,
            patch.object(run_all, "store_courses", return_value=0),
            patch.object(run_all, "count_new_courses", return_value=0),
            patch.object(run_all, "create_log_entry"),
            patch.object(run_all, "update_provider_status"),
            patch.dict("os.environ", {"VALIDATE_ACTIVE_COURSES": "false"}),
        ):
            summary = run_all.run_all_scrapers(max_workers=1, provider_filter="prov-uuid-123")

        mock_create.assert_called_once_with("Courson")
        assert summary["total_providers"] == 1
        assert summary["succeeded"] == 1
