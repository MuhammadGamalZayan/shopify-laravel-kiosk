-- Kiosk API update 2026-12-02: cashier and kitchen screens.
-- phpMyAdmin → the kiosk database → SQL → paste everything → Go. Run it ONCE.
-- It only ADDS columns; no existing data is changed or deleted.

ALTER TABLE `kiosks` ADD `role` varchar(16) NOT NULL DEFAULT 'kiosk' AFTER `name`;
ALTER TABLE `kiosks` ADD INDEX `kiosks_role_index`(`role`);

ALTER TABLE `kiosk_checkouts` ADD `cash_paid_at` timestamp NULL AFTER `paid_at`;
ALTER TABLE `kiosk_checkouts` ADD `cancelled_at` timestamp NULL AFTER `cash_paid_at`;
ALTER TABLE `kiosk_checkouts` ADD `cashier_id` bigint unsigned NULL AFTER `cancelled_at`;
ALTER TABLE `kiosk_checkouts` ADD CONSTRAINT `kiosk_checkouts_cashier_id_foreign` FOREIGN KEY (`cashier_id`) REFERENCES `kiosks` (`id`) ON DELETE SET NULL;
ALTER TABLE `kiosk_checkouts` ADD `kitchen_status` varchar(16) NULL AFTER `cashier_id`;
ALTER TABLE `kiosk_checkouts` ADD `kitchen_received_at` timestamp NULL AFTER `kitchen_status`;
ALTER TABLE `kiosk_checkouts` ADD `kitchen_updated_at` timestamp NULL AFTER `kitchen_received_at`;
ALTER TABLE `kiosk_checkouts` ADD `fulfilled_at` timestamp NULL AFTER `kitchen_updated_at`;
ALTER TABLE `kiosk_checkouts` ADD INDEX `kiosk_checkouts_kitchen_status_created_at_index`(`kitchen_status`, `created_at`);
ALTER TABLE `kiosk_checkouts` ADD INDEX `kiosk_checkouts_payment_method_status_cash_paid_at_index`(`payment_method`, `status`, `cash_paid_at`);

-- Laravel's record that this migration ran.
INSERT INTO `migrations` (`migration`, `batch`)
SELECT '2026_12_02_150000_add_staff_roles_and_order_handling', COALESCE(MAX(`batch`), 0) + 1 FROM `migrations`;

-- ---------------------------------------------------------------------------------
-- LATER, when the cashier and kitchen Shopify customer accounts exist: put their
-- customer ids and the SAME branch name as the kiosk (see: SELECT * FROM kiosks;),
-- remove the "-- " in front of the two lines, and run them.
-- ---------------------------------------------------------------------------------
-- INSERT INTO kiosks (name, role, branch, shopify_customer_id, paymob_terminal_id, is_active, created_at, updated_at) VALUES ('Cashier', 'cashier', 'BRANCH NAME', 1111111111, NULL, 1, NOW(), NOW());
-- INSERT INTO kiosks (name, role, branch, shopify_customer_id, paymob_terminal_id, is_active, created_at, updated_at) VALUES ('Kitchen', 'kitchen', 'BRANCH NAME', 2222222222, NULL, 1, NOW(), NOW());
