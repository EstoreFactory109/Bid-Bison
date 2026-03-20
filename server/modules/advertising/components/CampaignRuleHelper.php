<?php

namespace app\modules\advertising\components;

use app\components\DateHelper;
use yii\base\Component;
use yii\db\Connection;
use yii\helpers\Json;

class CampaignRuleHelper extends Component
{
    /**
     * calculate bid using campaign rule
     * @param $bidChangeType
     * @param $bidValueType
     * @param $bidValue
     * @param $oldBid
     * @return float|int
     */
    public function calculateBid($bidChangeType, $bidValueType, $bidValue, $oldBid)
    {
        $newBid = 0;
        if ($bidValue) {
            if ($bidChangeType == 'INCREASE') {
                if ($bidValueType == 'PERCENTAGE') {
                    $newBid = round(($oldBid + (($bidValue * $oldBid)/100)), 2);
                } else { // AMOUNT
                    $newBid = round(($oldBid + $bidValue), 2);
                }
            } else { // DECREASE
                if ($bidValueType == 'PERCENTAGE') {
                    $newBid = round(($oldBid - (($bidValue * $oldBid)/100)), 2);
                } else { // AMOUNT
                    $newBid = abs(round(($oldBid - $bidValue), 2));
                }
            }
        }
        return $newBid;
    }

    /**
     * calculate budget using campaign rule
     * @param $campaignRuleData
     * @param $oldBudget
     * @return float
     */
    public function calculateBudget($campaignRuleData, $oldBudget)
    {
        $increasedByPercent = $campaignRuleData['increase_by_percentage'];
        $increasedByAmount = $campaignRuleData['increased_budget_amount'];
        if ($campaignRuleData['increase_by_percentage']) {
            $newBudget = round(($oldBudget + (($increasedByPercent * $oldBudget)/100)), 2);
        } else {
            $newBudget = round(($oldBudget + $increasedByAmount), 2);
        }
        return $newBudget;
    }

    /**
     * get look back date range
     * @param $campaignRule
     * @param $currentDate
     * @return array
     */
    public function getLookBackDateRange($campaignRule, $currentDate)
    {
        $lookBackPeriodData = (!empty($campaignRule['time_periods'])) ? Json::decode($campaignRule['time_periods']) : [];
        $lookBackStartDate = (isset($lookBackPeriodData['start_date']) && !empty($lookBackPeriodData['start_date'])) ? $lookBackPeriodData['start_date'] : null;
        $lookBackEndDate = (isset($lookBackPeriodData['end_date']) && !empty($lookBackPeriodData['end_date'])) ? $lookBackPeriodData['end_date'] : null;
        $lookBackDuration = (isset($lookBackPeriodData['look_back_period']) && !empty($lookBackPeriodData['look_back_period'])) ? $lookBackPeriodData['look_back_period'] : null;
        $lookBackExcludeOrder = (isset($lookBackPeriodData['exclude_day_order']) && !empty($lookBackPeriodData['exclude_day_order'])) ? $lookBackPeriodData['exclude_day_order'] : null;
        $lookBackEndExcludeDays = (isset($lookBackPeriodData['exclude_days']) && !empty($lookBackPeriodData['exclude_days'])) ? $lookBackPeriodData['exclude_days'] : null;
        if ($lookBackDuration) { // if look back duration available
            $lookBackEndDate = $currentDate;
            $lookBackStartDate = date('Y-m-d', strtotime('-' . $lookBackDuration . ' days', strtotime($lookBackEndDate)));
            if ($lookBackExcludeOrder == FIRST_EXCLUDE_DAYS_ORDER_TYPE) {
                $lookBackStartDate = date('Y-m-d', strtotime('+' . $lookBackEndExcludeDays . ' days', strtotime($lookBackStartDate)));
            } elseif ($lookBackExcludeOrder == LAST_EXCLUDE_DAYS_ORDER_TYPE) {
                $lookBackEndDate = date('Y-m-d', strtotime('-' . $lookBackEndExcludeDays . ' days', strtotime($lookBackEndDate)));
            }
        }
        return ['lookBackStartDate' => $lookBackStartDate, 'lookBackEndDate' => $lookBackEndDate];
    }

    /**
     * create rule event log
     * @param $dbConnection
     * @param $campaignRuleId
     * @param $campaignMasterRuleId
     * @param $eventName
     * @param $eventType
     * @param $eventDetail
     * @param $nextScheduleDate
     * @param $nextScheduleTimestamp
     * @param $marketplaceName
     * @param $marketplaceId
     * @return bool
     */
    public function createRuleEventLog($dbConnection, $campaignRuleId, $campaignMasterRuleId, $eventName, $eventType, $eventDetail, $nextScheduleDate, $nextScheduleTimestamp, $marketplaceName, $marketplaceId)
    {
        $eventDetailJson = Json::encode($eventDetail);
        $eventLogData = [
            'event_date' => $nextScheduleDate,
            'event_name' => $eventName,
            'event_type' => $eventType,
            'event_status' => SCHEDULED_EVENT_STATUS,
            'event_details' => $eventDetailJson,
            'priority' => HIGH_PRIORITY,
            'marketplace_type' => 'amazon',
            'marketplace' => $marketplaceName,
            'marketplace_id' => $marketplaceId,
            'status' => 1, // Rule Scheduled
            'retry_count' => 0,
            'created_at' => time(),
            'updated_at' => time()
        ];
        $dbConnection->createCommand()->insert('system_event_processes', $eventLogData)->execute();
        if ($nextScheduleTimestamp < time()) {
            $dbConnection->createCommand()->update('rule_management', ['next_execution_time' => $nextScheduleTimestamp, 'updated_at' => time()], 'id = :rule_id', [':rule_id' => $campaignRuleId])->execute();
            $dbConnection->createCommand()->update('master_rule_data', ['next_execution_time' => $nextScheduleTimestamp, 'updated_at' => time()], 'id = :master_rule_id', [':master_rule_id' => $campaignMasterRuleId])->execute();
        } else {
            $dbConnection->createCommand()->update('rule_management', ['next_execution_time' => $nextScheduleTimestamp, 'updated_at' => time()], 'id = :rule_id AND (next_execution_time IS NULL OR next_execution_time = "")', [':rule_id' => $campaignRuleId])->execute();
            $dbConnection->createCommand()->update('master_rule_data', ['next_execution_time' => $nextScheduleTimestamp, 'updated_at' => time()], 'id = :master_rule_id AND (next_execution_time IS NULL OR next_execution_time = "")', [':master_rule_id' => $campaignMasterRuleId])->execute();
        }
        return true;
    }

    /**
     * get auto campaign targeting type
     * @param $longType
     * @return string|null
     */
    public function getAutoCampaignTargetingType($longType)
    {
        $autoTargetingTypeList = [
            'QUERY_BROAD_REL_MATCHES' => 'loose-match',
            'QUERY_HIGH_REL_MATCHES' => 'close-match',
            'ASIN_ACCESSORY_RELATED' => 'complements',
            'ASIN_SUBSTITUTE_RELATED' => 'substitutes',
        ];
        return (isset($autoTargetingTypeList[$longType])) ? $autoTargetingTypeList[$longType] : $longType;
    }
}