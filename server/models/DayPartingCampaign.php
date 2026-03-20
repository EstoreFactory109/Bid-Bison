<?php

namespace app\models;

use Yii;

/**
 * This is the model class for table "day_parting_campaign".
 *
 * @property int $id
 * @property int|null $day_parting_id
 * @property string|null $campaign_type
 * @property string|null $campaign_name
 * @property string|null $campaign_id
 * @property string|null $ad_group_id
 * @property string|null $keyword_type
 * @property string|null $keyword
 * @property string|null $marketplace_id
 * @property string|null $marketplace
 * @property string|null $region
 * @property int|null $created_at
 * @property int|null $updated_at
 * @property int|null $status
 */
class DayPartingCampaign extends \yii\db\ActiveRecord
{
    use DbConnection;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'day_parting_campaign';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['day_parting_id', 'created_at', 'updated_at', 'status'], 'integer'],
            [['ad_group_id', 'keyword_type', 'keyword'], 'string'],
            [['campaign_type', 'campaign_id', 'marketplace_id', 'marketplace', 'region'], 'string', 'max' => 100],
            [['campaign_name'], 'string', 'max' => 255],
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
            'ad_group_id' => 'Ad Group ID',
            'keyword_type' => 'Keyword Type',
            'keyword' => 'Keyword',
            'marketplace_id' => 'Marketplace ID',
            'marketplace' => 'Marketplace',
            'region' => 'Region',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
            'status' => 'Status',
        ];
    }
}
