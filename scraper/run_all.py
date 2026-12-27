"""
Udemy Course Finder — Standalone Live Scraper Runner

Executes all 10 scraper sources, parses live Udemy coupons,
persists results using a shared database connection pool, and
optionally validates active coupons against Udemy.
"""

import argparse
import os
import sys
import logging
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from src.db import Database
from src.providers import ALL_SCRAPERS, create_scraper
from src.pipeline.normalizer import normalize_batch
from src.pipeline.validator import validate_batch
from src.pipeline.language_filter import filter_english
from src.pipeline.deduplicator import deduplicate_batch
from src.pipeline.store import (
    store_courses,
    count_new_courses,
    create_log_entry,
    update_provider_status,
    notify_new_courses_digest,
    create_expiring_soon_notifications,
)
from src.pipeline.expiry_validator import validate_active_courses
from src.utils.http_client import HttpClient
from src.models import ScrapeResult

logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] [%(levelname)s] [%(name)s]: %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger("StandaloneScraper")


def _run_single_scraper(provider_name: str, db: Database) -> tuple[int, int, bool, int]:
    """Run an individual scraper and persist results using the shared Database."""
    scraper = create_scraper(provider_name)
    logger.info(f"🔎 Running scraper: {scraper.name} ({scraper.base_url})...")
    started_at = datetime.now(timezone.utc)

    try:
        raw_courses = scraper.scrape()
        courses_found = len(raw_courses)
        logger.info(f"Found {courses_found} raw course links from {scraper.name}")

        normalized = normalize_batch(raw_courses)
        valid, _ = validate_batch(normalized)
        english, _ = filter_english(valid)
        deduplicated = deduplicate_batch(english)
        new_count = count_new_courses(db, deduplicated)
        stored = store_courses(db, deduplicated, scraper.name)

        finished_at = datetime.now(timezone.utc)
        update_provider_status(db, scraper.name, "SUCCESS")

        result = ScrapeResult(
            provider_name=scraper.name,
            job_id="live-standalone-job",
            status="SUCCESS",
            message=f"Scraped {courses_found} links, saved/updated {stored} courses ({new_count} new).",
            courses_found=courses_found,
            courses_accepted=stored,
            courses_rejected=courses_found - stored,
            started_at=started_at,
            finished_at=finished_at,
        )
        create_log_entry(db, result, new_courses_count=new_count, notify=False)
        logger.info(f"✅ {scraper.name}: Saved {stored} courses to database\n")
        return courses_found, stored, True, new_count

    except Exception as e:
        finished_at = datetime.now(timezone.utc)
        error_msg = str(e)
        logger.error(f"❌ Failed scraping {scraper.name}: {error_msg}\n")
        try:
            update_provider_status(db, scraper.name, "FAILED")
            failed_result = ScrapeResult(
                provider_name=scraper.name,
                job_id="live-standalone-job",
                status="FAILED",
                message=f"Scraping failed: {error_msg}",
                started_at=started_at,
                finished_at=finished_at,
            )
            create_log_entry(db, failed_result, new_courses_count=0, notify=False)
        except Exception:
            pass
        return 0, 0, False, 0
    finally:
        scraper.close()


def _resolve_target_providers(
    db: Database, provider_filter: str | None
) -> list[str]:
    """Resolve optional provider name or DB ID into target scraper names."""
    if not provider_filter:
        return list(ALL_SCRAPERS)

    if provider_filter in ALL_SCRAPERS:
        return [provider_filter]

    row = db.execute_one(
        "SELECT name FROM providers WHERE id = %s",
        (provider_filter,),
    )
    if row and row.get("name"):
        return [row["name"]]

    raise ValueError(f"Unknown provider '{provider_filter}'")


def run_all_scrapers(
    max_workers: int = 5, provider_filter: str | None = None
) -> dict:
    default_db = os.path.abspath(
        os.path.join(os.path.dirname(__file__), "../backend/dev.db")
    )
    db_path = os.environ.get("DATABASE_URL", default_db)
    logger.info(
        f"🚀 Starting Standalone Scraper Engine (Parallel: {max_workers} threads) with DB: {db_path}"
    )

    total_scraped = 0
    total_stored = 0
    succeeded = 0
    failed = 0
    validation_summary = None
    target_providers: list[str] = []

    db = Database(
        db_path,
        min_connections=1,
        max_connections=max(2, max_workers),
    )
    db.connect()

    try:
        target_providers = _resolve_target_providers(db, provider_filter)

        new_by_provider: dict[str, int] = {}
        with ThreadPoolExecutor(max_workers=max_workers) as executor:
            futures = {
                executor.submit(_run_single_scraper, name, db): name
                for name in target_providers
            }

            for future in as_completed(futures):
                name = futures[future]
                try:
                    found, stored, ok, new_count = future.result()
                    total_scraped += found
                    total_stored += stored
                    if ok:
                        succeeded += 1
                        new_by_provider[name] = new_count
                    else:
                        failed += 1
                except Exception as e:
                    failed += 1
                    logger.error(f"Error getting result for {name}: {e}")

        if new_by_provider:
            notify_new_courses_digest(db, new_by_provider)

        should_validate = os.environ.get("VALIDATE_ACTIVE_COURSES", "true").lower() != "false"
        if should_validate:
            try:
                batch_size = max(1, int(os.environ.get("VALIDATE_BATCH_SIZE", "50")))
            except ValueError:
                batch_size = 50
            http_client = HttpClient(
                timeout_ms=int(os.environ.get("DEFAULT_TIMEOUT_MS", "30000")),
                max_retries=int(os.environ.get("MAX_RETRIES", "3")),
                delay_seconds=float(os.environ.get("SCRAPE_DELAY_SECONDS", "2")),
            )
            try:
                validation_summary = validate_active_courses(
                    db=db,
                    http=http_client,
                    batch_size=batch_size,
                )
                create_expiring_soon_notifications(db, hours_threshold=6)
            except Exception as e:
                logger.error(f"❌ Active course validation failed: {e}")
            finally:
                http_client.close()
    finally:
        db.disconnect()

    logger.info("=" * 60)
    logger.info(
        f"🎉 Completed {len(target_providers)} scrapers "
        f"(succeeded={succeeded}, failed={failed}). "
        f"Total courses found: {total_scraped}, saved/updated: {total_stored}"
    )
    logger.info("=" * 60)

    return {
        "total_providers": len(target_providers),
        "succeeded": succeeded,
        "failed": failed,
        "total_found": total_scraped,
        "total_stored": total_stored,
        "validation": validation_summary,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run standalone live scrapers")
    parser.add_argument(
        "--provider",
        help="Optional provider name or database ID to scrape only one source",
    )
    args = parser.parse_args()
    summary = run_all_scrapers(provider_filter=args.provider)
    if summary["total_providers"] > 0 and summary["succeeded"] == 0:
        sys.exit(1)
