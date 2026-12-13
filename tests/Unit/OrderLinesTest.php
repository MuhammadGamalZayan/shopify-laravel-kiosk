<?php

namespace Tests\Unit;

use App\Support\OrderLines;
use PHPUnit\Framework\TestCase;

class OrderLinesTest extends TestCase
{
    public function test_add_ons_come_right_under_their_product(): void
    {
        $lines = OrderLines::forDisplay([
            $this->line('Cone', ['_kiosk_group' => 'a']),
            $this->line('Cup'),
            $this->line('Chocolate sauce', ['_kiosk_group' => 'a', '_kiosk_addon_for' => 'Cone']),
            $this->line('Waffle', ['_kiosk_group' => 'b']),
            $this->line('Nuts', ['_kiosk_group' => 'a', '_kiosk_addon_for' => 'Cone']),
            $this->line('Cream', ['_kiosk_group' => 'b', '_kiosk_addon_for' => 'Waffle']),
        ]);

        $this->assertSame(
            ['Cone', 'Chocolate sauce', 'Nuts', 'Cup', 'Waffle', 'Cream'],
            array_column($lines, 'title'),
        );
        $this->assertSame(
            [false, true, true, false, false, true],
            array_column($lines, 'is_addon'),
        );
    }

    public function test_an_add_on_listed_before_its_product_still_goes_under_it(): void
    {
        $lines = OrderLines::forDisplay([
            $this->line('Chocolate sauce', ['_kiosk_group' => 'a', '_kiosk_addon_for' => 'Cone']),
            $this->line('Cone', ['_kiosk_group' => 'a']),
        ]);

        $this->assertSame(['Cone', 'Chocolate sauce'], array_column($lines, 'title'));
    }

    public function test_an_add_on_without_its_product_stays_in_place(): void
    {
        $lines = OrderLines::forDisplay([
            $this->line('Cup'),
            $this->line('Chocolate sauce', ['_kiosk_group' => 'gone', '_kiosk_addon_for' => 'Cone']),
        ]);

        $this->assertSame(['Cup', 'Chocolate sauce'], array_column($lines, 'title'));
        $this->assertTrue($lines[1]['is_addon']);
    }

    public function test_lines_without_properties_are_unchanged(): void
    {
        $lines = OrderLines::forDisplay([$this->line('Cone'), $this->line('Cup', null)]);

        $this->assertSame(['Cone', 'Cup'], array_column($lines, 'title'));
        $this->assertSame([false, false], array_column($lines, 'is_addon'));
    }

    /**
     * @param  array<string, string>|null  $properties
     * @return array<string, mixed>
     */
    private function line(string $title, ?array $properties = []): array
    {
        return ['title' => $title, 'quantity' => 1, 'properties' => $properties];
    }
}
