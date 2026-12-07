-- kiosk-api update 2026-12-03: orders sent back to the cashier, card refunds, history.
-- Run ONCE in cPanel → phpMyAdmin → database of the HOST (not localhost) → SQL tab.
-- Needs the 2026-12-02 update first (kiosk_checkouts.fulfilled_at must exist).

ALTER TABLE `kiosk_checkouts`
  ADD `returned_at` TIMESTAMP NULL DEFAULT NULL AFTER `fulfilled_at`,
  ADD `refunded_at` TIMESTAMP NULL DEFAULT NULL AFTER `returned_at`,
  ADD INDEX `kiosk_checkouts_returned_at_index` (`returned_at`);

INSERT INTO `migrations` (`migration`, `batch`)
SELECT '2026_12_03_100000_add_returns_and_refunds_to_kiosk_checkouts', COALESCE(MAX(`batch`), 0) + 1 FROM `migrations`;
