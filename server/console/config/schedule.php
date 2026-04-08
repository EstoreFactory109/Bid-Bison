<?php
/**
 * @var \omnilight\scheduling\Schedule $schedule
 */

// Place here all of your cron jobs

// Run pending user database migrations every minute
$schedule->command("user-migration/run")->everyMinute();

// This command will execute ls command every five minutes
use app\models\User;
use app\components\DbHelper;
use app\components\LogHelper;

$logHelperObj = new LogHelper();
$dbHelperObj = new DbHelper();

// Update pending report log in user table
$schedule->command("report/log/update-pending-count")->everyNMinutes(30);

// Update schedule status
$schedule->command("report/log/update-user-schedule-status")->cron('30 22 * * *');

// Sync brand and images in product report
$schedule->command("product-report/sync-images")->cron('0 */5 * * *');

//Sync stock in product report
$schedule->command("product-report/sync-product-stock")->cron('0 */8 * * *');

## Request All Campaign List Export
$schedule->command("advertising/campaign/request-all-campaign-list-export")->cron('0 9 * * *');

## Download All Campaign List Export
$schedule->command("advertising/campaign/download-all-campaign-list-export")->cron('30 9 * * *');

// Create Campaign Rule Logs
$schedule->command("advertising/campaign-rules/create-rule-logs")->cron('0 4 * * *');

// Create day-parting logs
$schedule->command("advertising/day-parting/insert-logs")->cron('0 */1 * * *');

$schedule->command("advertising/log/update-reprocess-logs")->cron('30 */1 * * *');

// ──────────────────────────────────────────────────────────────
// SP-API Report Pipeline (previously missing)
// ──────────────────────────────────────────────────────────────

// Create daily SP-API report logs for all users (runs at midnight per marketplace timezone)
$users = User::find()
    ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
    ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
    ->andWhere(['status' => User::ACTIVE_STATUS])
    ->andWhere(['deleted_at' => null])
    ->select(['id'])->column();

foreach ($users as $userId) {
    // Create daily report log entries (SP-API + Financial + Shipment)
    $schedule->command("report/log/create-report-log {$userId}")->cron('15 0 * * *');

    // Create current-day intraday report logs (SP-API)
    $schedule->command("report/log/create-current-day-report-logs {$userId}")->cron('0 */3 * * *');

    // Process pending SP-API reports via Lambda
    $schedule->command("report/log/process-log {$userId}")->cron('0 */2 * * *');
}

// ──────────────────────────────────────────────────────────────
// Advertising Report Pipeline (previously missing)
// ──────────────────────────────────────────────────────────────

foreach ($users as $userId) {
    // Create daily advertising report log entries
    $schedule->command("advertising/log/insert-log {$userId}")->cron('30 0 * * *');

    // Create current-day intraday advertising report logs
    $schedule->command("advertising/log/insert-current-day-report-logs {$userId}")->cron('0 */3 * * *');

    // Process pending advertising reports (downloads from Amazon Ads API)
    $schedule->command("advertising/log/process-log {$userId}")->cron('30 */2 * * *');

    // Hourly SP campaign log + process for day-parting data
    $schedule->command("advertising/log/insert-log-hourly {$userId}")->cron('0 */1 * * *');
}

