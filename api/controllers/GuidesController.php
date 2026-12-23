<?php
/*
 * Copyright 2026 Lê Ngọc Tân
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * DetectPlanet — Guides controller.
 * GET /guides
 */

require_once __DIR__ . '/../services/database.php';

class GuidesController {
    public function handle() {
        global $pdo;
        $pdo = requireDb();
        sendJson(loadGuides($pdo));
    }
}
