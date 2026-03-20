<?php

namespace app\models;

use Yii;

/**
 * This is the model class for table "adv_performance_reduced".
 *
 * @property int $id
 * @property string|null $date
 * @property string|null $advertising_type
 * @property string|null $previous_start_date
 * @property string|null $previous_end_date
 * @property float|null $previous_sales
 * @property string|null $current_start_date
 * @property string|null $current_end_date
 * @property float|null $current_sales
 * @property string|null $marketplace_id
 * @property string|null $marketplace
 * @property string|null $region
 * @property int|null $created_at
 * @property int|null $updated_at
 * @property int|null $status
 */
class AdvPerformanceReduced extends \yii\db\ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'adv_performance_reduced';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['date', 'previous_start_date', 'previous_end_date', 'current_start_date', 'current_end_date'], 'safe'],
            [['previous_sales', 'current_sales'], 'number'],
            [['created_at', 'updated_at', 'status'], 'integer'],
            [['advertising_type'], 'string', 'max' => 50],
            [['marketplace_id', 'marketplace', 'region'], 'string', 'max' => 100],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'date' => 'Date',
            'advertising_type' => 'Advertising Type',
            'previous_start_date' => 'Previous Start Date',
            'previous_end_date' => 'Previous End Date',
            'previous_sales' => 'Previous Sales',
            'current_start_date' => 'Current Start Date',
            'current_end_date' => 'Current End Date',
            'current_sales' => 'Current Sales',
            'marketplace_id' => 'Marketplace ID',
            'marketplace' => 'Marketplace',
            'region' => 'Region',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
            'status' => 'Status',
        ];
    }
}
