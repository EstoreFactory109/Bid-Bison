<?php

namespace app\modules\advertising\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;
use app\modules\advertising\models\AllCampaignList;

/**
 * AllCampaignListSearch represents the model behind the search form of `app\modules\advertising\models\AllCampaignList`.
 */
class AllCampaignListSearch extends AllCampaignList
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'status', 'created_at', 'updated_at'], 'integer'],
            [['ad_type', 'campaign_id', 'campaign_name', 'start_date', 'end_date', 'state', 'delivery_status', 'bid_strategy', 'placement_bid_adjustments', 'recurrence_time_period', 'budget_type', 'budget_currency', 'targeting_settings', 'creation_date_time', 'last_updated_date_time', 'marketplace', 'marketplace_id', 'profile_id', 'portfolio_id'], 'safe'],
            [['budget_amount'], 'number'],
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
        $query = AllCampaignList::find();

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
            //'start_date' => $this->start_date,
            //'end_date' => $this->end_date,
            'budget_amount' => $this->budget_amount,
            'status' => $this->status,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
        ]);

        $query->andFilterWhere(['like', 'ad_type', $this->ad_type])
            ->andFilterWhere(['like', 'campaign_id', $this->campaign_id])
            ->andFilterWhere(['like', 'portfolio_id', $this->portfolio_id])
            ->andFilterWhere(['like', 'campaign_name', $this->campaign_name])
            ->andFilterWhere(['like', 'state', $this->state])
            ->andFilterWhere(['like', 'delivery_status', $this->delivery_status])
            ->andFilterWhere(['like', 'bid_strategy', $this->bid_strategy])
            ->andFilterWhere(['like', 'placement_bid_adjustments', $this->placement_bid_adjustments])
            ->andFilterWhere(['like', 'recurrence_time_period', $this->recurrence_time_period])
            ->andFilterWhere(['like', 'budget_type', $this->budget_type])
            ->andFilterWhere(['like', 'budget_currency', $this->budget_currency])
            ->andFilterWhere(['like', 'targeting_settings', $this->targeting_settings])
            ->andFilterWhere(['like', 'creation_date_time', $this->creation_date_time])
            ->andFilterWhere(['like', 'last_updated_date_time', $this->last_updated_date_time])
            ->andFilterWhere(['like', 'marketplace', $this->marketplace])
            ->andFilterWhere(['like', 'marketplace_id', $this->marketplace_id])
            ->andFilterWhere(['like', 'profile_id', $this->profile_id]);

        $orderColumn = isset($params['AllCampaignListSearch']['order_column']) ? $params['AllCampaignListSearch']['order_column'] : null;
        $orderValue = isset($params['AllCampaignListSearch']['order_value']) ? $params['AllCampaignListSearch']['order_value'] : null;
        $orderSort = SORT_DESC;
        if($orderValue == 'SORT_ASC') {
            $orderSort = SORT_ASC;
        }
        if(!empty($orderColumn) && !empty($orderValue)) {
            $query->orderBy([$orderColumn => $orderSort]);
        } else {
            $query->orderBy(['id' => SORT_DESC]);
        }

        return $dataProvider;
    }

    public function getAllCampaignList($params)
    {
        $this->load($params);
        $campaigns =  AllCampaignList::find();
        if(!empty($params['AllCampaignListSearch']['is_export'])) {
            $campaigns->select('id, campaign_name, ad_type, campaign_id, targeting_settings, state as status, budget_type, 
                    start_date, end_date, budget_amount as total_budget, portfolio_id, bid_strategy');
        }
        $campaigns = $campaigns->andWhere(['marketplace_id' => $this->marketplace_id])
            ->andFilterWhere(['like', 'campaign_name', $this->campaign_name])->andFilterWhere(['ad_type' => $this->ad_type])
            ->andFilterWhere(['targeting_settings' => $this->targeting_settings])->andFilterWhere(['state' => $this->state])
            ->andFilterWhere(['like', 'portfolio_id', $this->portfolio_id])
            ->asArray()->all();
        return $campaigns;
    }
}
