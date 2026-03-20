<?php

namespace app\modules\advertising\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;
use app\modules\advertising\models\AdvertisingCampaigns;

/**
 * AdvertisingCampaignsSearch represents the model behind the search form of `app\modules\advertising\models\AdvertisingCampaigns`.
 */
class AdvertisingCampaignsSearch extends AdvertisingCampaigns
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'top_of_search_placement', 'product_pages_placement', 'is_fully_created', 'status', 'created_at', 'updated_at'], 'integer'],
            [['advertising_type', 'campaign_name', 'campaign_id', 'start_date', 'end_date', 'targeting_type', 'budget_type', 'budget_currency', 'bidding_strategy_type', 'campaign_state', 'portfolio_id'], 'safe'],
            [['budget_amount'], 'number'],
            [['search_text'], 'safe'],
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
        $query = AdvertisingCampaigns::find();

        // add conditions that should always apply here

        $dataProvider = new ActiveDataProvider([
            'query' => $query,
            'sort' => [
                'defaultOrder' => [
                    'id' => SORT_DESC
                ]
            ]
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
            'start_date' => $this->start_date,
            'end_date' => $this->end_date,
            'budget_amount' => $this->budget_amount,
            'top_of_search_placement' => $this->top_of_search_placement,
            'product_pages_placement' => $this->product_pages_placement,
            'is_fully_created' => $this->is_fully_created,
            'status' => $this->status,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
        ]);

        $query->andFilterWhere(['like', 'advertising_type', $this->advertising_type])
            ->andFilterWhere(['like', 'campaign_name', $this->campaign_name])
            ->andFilterWhere(['like', 'campaign_id', $this->campaign_id])
            ->andFilterWhere(['like', 'targeting_type', $this->targeting_type])
            ->andFilterWhere(['like', 'budget_type', $this->budget_type])
            ->andFilterWhere(['like', 'budget_currency', $this->budget_currency])
            ->andFilterWhere(['like', 'bidding_strategy_type', $this->bidding_strategy_type])
            ->andFilterWhere(['like', 'campaign_state', $this->campaign_state])
            ->andFilterWhere(['OR', ['like', 'campaign_name', $this->search_text], ['like', 'campaign_id', $this->search_text]])
            ->andFilterWhere(['like', 'portfolio_id', $this->portfolio_id]);

        return $dataProvider;
    }
}
