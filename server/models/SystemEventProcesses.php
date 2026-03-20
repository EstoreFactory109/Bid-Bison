<?php

namespace app\models;

use Yii;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;

/**
 * This is the model class for table "system_event_processes".
 *
 * @property int $id
 * @property int|null $user_data_scheduler_id
 * @property string|null $event_date
 * @property string|null $event_name
 * @property string|null $event_type
 * @property string|null $event_status
 * @property string|null $event_details
 * @property int|null $priority
 * @property int|null $retry_count
 * @property int|null $is_dependent
 * @property string|null $execution_time
 * @property string|null $marketplace
 * @property string|null $marketplace_id
 * @property int|null $status
 * @property string|null $note
 * @property int|null $created_at
 * @property int|null $updated_at
 */
class SystemEventProcesses extends \yii\db\ActiveRecord
{
    const HIGH_PRIORITY = 1;
    const MEDIUM_PRIORITY = 2;
    const LOW_PRIORITY = 3;
    const INPROGRESS_EVENT_STATUS = 'IN_PROGRESS';
    const PENDING_EVENT_STATUS = 'PENDING';
    const DONE_EVENT_STATUS = 'DONE';
    const FAIL_EVENT_STATUS = 'FAIL';

    public $filter_date;

    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'system_event_processes';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['user_data_scheduler_id', 'priority', 'retry_count', 'is_dependent', 'status', 'created_at', 'updated_at'], 'integer'],
            [['event_date'], 'safe'],
            [['event_details', 'note'], 'string'],
            [['event_name', 'event_type', 'event_status'], 'string', 'max' => 255],
            [['execution_time'], 'string', 'max' => 50],
            [['marketplace', 'marketplace_id'], 'string', 'max' => 100],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'user_data_scheduler_id' => 'User Data Scheduler ID',
            'event_date' => 'Event Date',
            'event_name' => 'Event Name',
            'event_type' => 'Event Type',
            'event_status' => 'Event Status',
            'event_details' => 'Event Details',
            'priority' => 'Priority',
            'retry_count' => 'Retry Count',
            'is_dependent' => 'Is Dependent',
            'execution_time' => 'Execution Time',
            'marketplace' => 'Marketplace',
            'marketplace_id' => 'Marketplace ID',
            'status' => 'Status',
            'note' => 'Note',
            'created_at' => 'Date & Time Log created',
            'updated_at' => 'Updated At',
        ];
    }

    public static function getEventTypes($eventType = null)
    {
        $eventTypes = [
            'sp_api_report' => 'SP API Report',
            'advertising_report' => 'Advertising Report',
            'financial_api' => 'Financial API',
        ];
        if ($eventType) {
            return isset($eventTypes[$eventType]) ? $eventTypes[$eventType] : null;
        }
        return $eventTypes;
    }

    /**
     * get status label with/out html
     * @param null $status
     * @param false $html
     * @return array|mixed
     */
    public static function getStatusLabel($status = null, $html = false)
    {
        $statusData = [
            PENDING_EVENT_STATUS => ($html) ? '<span class="badge badge-light-warning">' . PENDING_EVENT_STATUS . '</span>' : PENDING_EVENT_STATUS,
            IN_PROGRESS_EVENT_STATUS => ($html) ? '<span class="badge badge-light-info">' . IN_PROGRESS_EVENT_STATUS . '</span>' : IN_PROGRESS_EVENT_STATUS,
            DONE_EVENT_STATUS => ($html) ? '<span class="badge badge-light-success">' . DONE_EVENT_STATUS . '</span>' : DONE_EVENT_STATUS,
            FAIL_EVENT_STATUS => ($html) ? '<span class="badge badge-light-danger">' . FAIL_EVENT_STATUS . '</span>' : FAIL_EVENT_STATUS,
            CANCELLED_EVENT_STATUS => ($html) ? '<span class="badge badge-light-danger">' . CANCELLED_EVENT_STATUS . '</span>' : CANCELLED_EVENT_STATUS,
            FATAL_EVENT_STATUS => ($html) ? '<span class="badge badge-light-danger">' . FATAL_EVENT_STATUS . '</span>' : FATAL_EVENT_STATUS,
            NOT_FOUND_EVENT_STATUS => ($html) ? '<span class="badge badge-light-danger">' . NOT_FOUND_EVENT_STATUS . '</span>' : NOT_FOUND_EVENT_STATUS,
        ];

        if ($status) {
            if (isset($statusData[$status])) {
                return $statusData[$status];
            }
            return $statusData[PENDING_EVENT_STATUS];
        }
        return $statusData;
    }

    /**
     * get event name list group with event type
     * @return array
     */
    public function getEventNameList()
    {
        $eventNameData = self::find()
            ->select(['event_name', 'event_type'])
            ->groupBy(['event_name'])
            ->asArray()
            ->all();
        return ArrayHelper::map($eventNameData, 'event_name', 'event_name');
    }

    /**
     * Get marketplace name list
     * @return array
     */
    public static function getMarketplaceNameList()
    {
        $eventNameData = self::find()
            ->select(['marketplace'])
            ->groupBy(['marketplace'])
            ->asArray()
            ->all();
        return ArrayHelper::map($eventNameData, 'marketplace', 'marketplace');
    }

    /**
     * get event date range from event details JSON
     * @return string
     */
    public function getEventDateRange()
    {
        try {
            $eventDetails = $this->event_details;
            if ($this->event_type == 'Calculations') {
                return $this->event_date;
            }
            if ($eventDetails) {
                $eventDetailsArray = Json::decode($eventDetails);
                if (isset($eventDetailsArray['profile_id']) && !empty($eventDetailsArray['profile_id'])) {
                    return $this->event_date;
                } else {
                    if ($eventDetailsArray) {
                        if ($this->event_type == 'SP API Report') {
                            $startDate = (isset($eventDetailsArray['data_start_time'])) ? $eventDetailsArray['data_start_time'] : '';
                            $endDate = (isset($eventDetailsArray['data_end_time'])) ? $eventDetailsArray['data_end_time'] : '';
                            return $startDate . ' to ' . $endDate;
                        } else if ($this->event_type == 'Financial API') {
                            $startDate = (isset($eventDetailsArray['start_date'])) ? date('Y-m-d', strtotime($eventDetailsArray['start_date'])) : '';
                            $endDate = (isset($eventDetailsArray['end_date'])) ? date('Y-m-d', strtotime($eventDetailsArray['end_date'])) : '';
                            return $startDate . ' to ' . $endDate;
                        } else if ($this->event_type == 'Brand Wise' || $this->event_type == 'SKU Wise') {
                            $startDate = (isset($eventDetailsArray['startDate'])) ? $eventDetailsArray['startDate'] : '';
                            $endDate = (isset($eventDetailsArray['endDate'])) ? $eventDetailsArray['endDate'] : '';
                            return $startDate . ' to ' . $endDate;
                        }

                    }
                }
            }
            return '-';
        } catch (\Exception $e) {
            return '-';
        }
    }

    public static function getSystemEventName($eventType =null)
    {
        $eventNames = [
            'productData' => [
                'SYNC_PRODUCT_IN_SKU_DATA'
            ],
            'skuData' => [
                 'SYNC_SKU_IMAGES',
                 'FETCH_SKU_PRODUCT_CATEGORIES',
                 'FETCH_SKU_PRODUCT_FEES'
            ],
            'financeData' => [
                'SYNC_FINANCE_ORDER_DATE',
            ],
            'brandData' => [
                'SYNC_BRAND'
            ],
            'vatData' => [
                'SYNC_VAT'
            ],
        ];
        if($eventType) {
            $eventName = isset($eventNames[$eventType]) ? $eventNames[$eventType] : [];
            return $eventName;
        }else{
            return $eventNames;
        }
    }

    public static function getRegionWiseEventName($eventType =null)
    {
        $eventNames = [

            /*'brandWise' =>[
                'SYNC_BRAND_WISE_DATA',
                'SYNC_BRAND_WISE_ORDER_DATA',
                'SYNC_BRAND_WISE_ORDER_FEES',
                'SYNC_BRAND_WISE_REFUND_FEES'
            ],*/
            /*'skuWise' =>[
                'SYNC_SKU_WISE_DATA',
                'SYNC_SKU_WISE_ORDER_DATA',
                'SYNC_SKU_WISE_ORDER_FEES',
                'SYNC_SKU_WISE_REFUND_FEES'
            ],*/
            /*'orderWise' =>[
                'SYNC_ORDER_WISE_DATA'
            ]*/
        ];
        if($eventType) {
            $eventName = isset($eventNames[$eventType]) ? $eventNames[$eventType] : [];
            return $eventName;
        }else{
            return $eventNames;
        }
    }
}
