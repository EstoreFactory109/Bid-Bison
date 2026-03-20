<?php

namespace app\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;
use app\models\DayPartingHistoryLog;

/**
 * DayPartingHistoryLogSearch represents the model behind the search form of `app\models\DayPartingHistoryLog`.
 */
class DayPartingHistoryLogSearch extends DayPartingHistoryLog
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'system_event_process_id', 'status', 'created_at', 'updated_at'], 'integer'],
            [['date', 'advertising_type', 'campaign_id', 'campaign_name', 'ad_group_id', 'ad_group_name', 'target_id', 'target_text', 'targeting_expression_type', 'targeting_expression_value', 'keyword_id', 'keyword_text', 'match_type', 'remark', 'marketplace_id', 'marketplace_name', 'profile_id'], 'safe'],
            [['old_bid', 'new_bid'], 'number'],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function scenarios()
    {
        // bypass scenarios() implementation in the parent class
        return Model::scenarios();
    }

    /**
     * Creates data provider instance with search query applied
     *
     * @param array $params
     *
     * @return ActiveDataProvider
     */
    public function search($params)
    {
        $query = DayPartingHistoryLog::find();

        // add conditions that should always apply here

        $dataProvider = new ActiveDataProvider([
            'query' => $query,
        ]);

        $this->load($params);

        if (!$this->validate()) {
            // uncomment the following line if you do not want to return any records when validation fails
            // $query->where('0=1');
            return $dataProvider;
        }

        // grid filtering conditions
        $query->andFilterWhere([
            'id' => $this->id,
            'system_event_process_id' => $this->system_event_process_id,
            'date' => $this->date,
            'old_bid' => $this->old_bid,
            'new_bid' => $this->new_bid,
            'status' => $this->status,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
        ]);

        $query->andFilterWhere(['like', 'advertising_type', $this->advertising_type])
            ->andFilterWhere(['like', 'campaign_id', $this->campaign_id])
            //->andFilterWhere(['like', 'campaign_name', $this->campaign_name])
            ->andFilterWhere(['like', 'ad_group_id', $this->ad_group_id])
            ->andFilterWhere(['like', 'ad_group_name', $this->ad_group_name])
            ->andFilterWhere(['like', 'target_id', $this->target_id])
            ->andFilterWhere(['like', 'target_text', $this->target_text])
            ->andFilterWhere(['like', 'targeting_expression_type', $this->targeting_expression_type])
            ->andFilterWhere(['like', 'targeting_expression_value', $this->targeting_expression_value])
            ->andFilterWhere(['like', 'keyword_id', $this->keyword_id])
            //->andFilterWhere(['like', 'keyword_text', $this->keyword_text])
            ->andFilterWhere(['like', 'match_type', $this->match_type])
            ->andFilterWhere(['like', 'remark', $this->remark])
            ->andFilterWhere(['like', 'marketplace_id', $this->marketplace_id])
            ->andFilterWhere(['like', 'marketplace_name', $this->marketplace_name])
            ->andFilterWhere(['like', 'profile_id', $this->profile_id]);

        $dayPartingId = isset($params['DayPartingHistoryLogSearch']['day_parting_id']) ? $params['DayPartingHistoryLogSearch']['day_parting_id'] : 0;
        $query->andWhere(['day_parting_id' => $dayPartingId]);

        $date = isset($params['DayPartingHistoryLogSearch']['date']) ? $params['DayPartingHistoryLogSearch']['date'] : null;
        $query->andFilterWhere(['date' => $date]);

        $search = isset($params['DayPartingHistoryLogSearch']['search']) ? $params['DayPartingHistoryLogSearch']['search'] : null;
        if(!empty($search)) {
            $query->andFilterWhere([
                'OR',
                ['like', 'campaign_name', $search],
                ['like', 'keyword_text', $search],
            ]);
        }

        if(!empty($params['DayPartingHistoryLogSearch']['timing'])) {
            $timing = $params['DayPartingHistoryLogSearch']['timing'];
            $query->andWhere(['time' => $timing]);
        }

        return $dataProvider;
    }
}
