<?php

namespace app\models;

use Yii;

/**
 * This is the model class for table "day_parting_configuration".
 *
 * @property int $id
 * @property int|null $day_parting_id
 * @property string|null $campaign_type
 * @property string|null $campaign_name
 * @property string|null $campaign_id
 * @property string|null $day_name
 * @property string|null $time_value
 * @property float|null $cell_value
 * @property string|null $marketplace_id
 * @property string|null $marketplace
 * @property string|null $region
 * @property int|null $created_at
 * @property int|null $updated_at
 * @property int|null $status
 */
class DayPartingConfiguration extends \yii\db\ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'day_parting_configuration';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['day_parting_id', 'created_at', 'updated_at', 'status'], 'integer'],
            [['cell_value'], 'number'],
            [['campaign_type', 'campaign_id', 'marketplace_id', 'marketplace', 'region'], 'string', 'max' => 100],
            [['campaign_name'], 'string', 'max' => 255],
            [['day_name'], 'string', 'max' => 20],
            [['time_value'], 'string', 'max' => 10],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'day_parting_id' => 'Day Parting ID',
            'campaign_type' => 'Campaign Type',
            'campaign_name' => 'Campaign Name',
            'campaign_id' => 'Campaign ID',
            'day_name' => 'Day Name',
            'time_value' => 'Time Value',
            'cell_value' => 'Cell Value',
            'marketplace_id' => 'Marketplace ID',
            'marketplace' => 'Marketplace',
            'region' => 'Region',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
            'status' => 'Status',
        ];
    }
}
