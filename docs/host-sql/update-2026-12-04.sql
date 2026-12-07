-- kiosk-api update 2026-12-04: coupons and Shopify discounts on kiosk orders.
-- Run ONCE in cPanel → phpMyAdmin → database of the HOST (not localhost) → SQL tab.
-- Needs the 2026-12-03 update first.

ALTER TABLE `kiosk_checkouts`
  ADD `subtotal` BIGINT UNSIGNED NULL DEFAULT NULL AFTER `total`,
  ADD `discount_total` BIGINT UNSIGNED NOT NULL DEFAULT 0 AFTER `subtotal`,
  ADD `discount_code` VARCHAR(64) NULL DEFAULT NULL AFTER `discount_total`,
  ADD `discounts` JSON NULL DEFAULT NULL AFTER `discount_code`,
  ADD INDEX `kiosk_checkouts_discount_code_index` (`discount_code`);

INSERT INTO `migrations` (`migration`, `batch`)
SELECT '2026_12_04_100000_add_discounts_to_kiosk_checkouts', COALESCE(MAX(`batch`), 0) + 1 FROM `migrations`;
