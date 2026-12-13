<?php

namespace App\Support;

/**
 * Order lines in the order people should read them: each product followed by its add-ons.
 *
 * The kiosk menu adds a product's add-ons as their own lines (each at its own Shopify price),
 * tied to the product by two hidden line properties:
 *  - _kiosk_group: the same id on the product and its add-ons;
 *  - _kiosk_addon_for: only on add-ons (the product's title).
 * An add-on whose product isn't in the order stays where it was, still marked as an add-on.
 */
final class OrderLines
{
    public const GROUP = '_kiosk_group';

    public const ADDON_FOR = '_kiosk_addon_for';

    /**
     * @param  list<array<string, mixed>>  $lines
     * @return list<array<string, mixed>> the same lines, reordered, each with is_addon
     */
    public static function forDisplay(array $lines): array
    {
        $lines = array_values(array_map(fn (array $line): array => [
            ...$line,
            'is_addon' => self::isAddon($line),
        ], $lines));

        // Add-ons by group, kept in their own order.
        $addonsByGroup = [];
        foreach ($lines as $index => $line) {
            $group = self::group($line);
            if ($line['is_addon'] && $group !== null) {
                $addonsByGroup[$group][] = $index;
            }
        }

        $ordered = [];
        $placed = [];
        $placedGroups = [];

        foreach ($lines as $index => $line) {
            if (isset($placed[$index])) {
                continue;
            }

            if ($line['is_addon'] && self::hasMainLine($lines, self::group($line))) {
                continue; // placed under its product
            }

            $ordered[] = $line;
            $placed[$index] = true;

            $group = self::group($line);
            if (! $line['is_addon'] && $group !== null && ! isset($placedGroups[$group])) {
                $placedGroups[$group] = true;
                foreach ($addonsByGroup[$group] ?? [] as $addonIndex) {
                    $ordered[] = $lines[$addonIndex];
                    $placed[$addonIndex] = true;
                }
            }
        }

        return $ordered;
    }

    /**
     * @param  array<string, mixed>  $line
     */
    public static function isAddon(array $line): bool
    {
        return trim((string) data_get($line, 'properties.'.self::ADDON_FOR, '')) !== '';
    }

    /**
     * @param  array<string, mixed>  $line
     */
    private static function group(array $line): ?string
    {
        $group = trim((string) data_get($line, 'properties.'.self::GROUP, ''));

        return $group === '' ? null : $group;
    }

    /**
     * @param  list<array<string, mixed>>  $lines
     */
    private static function hasMainLine(array $lines, ?string $group): bool
    {
        if ($group === null) {
            return false;
        }

        foreach ($lines as $line) {
            if (! $line['is_addon'] && self::group($line) === $group) {
                return true;
            }
        }

        return false;
    }
}
