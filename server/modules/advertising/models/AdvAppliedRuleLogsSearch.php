<?php

namespace app\modules\advertising\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;
use app\modules\advertising\models\AdvAppliedRuleLogs;

/**
 * AdvAppliedRuleLogsSearch represents the model behind the search form of `app\modules\advertising\models\AdvAppliedRuleLogs`.
 */
class AdvAppliedRuleLogsSearch extends AdvAppliedRuleLogs
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'master_rule_id', 'rule_id', 'status', 'created_at', 'updated_at'], 'integer'],
            [['date', 'rule_type', 'advertising_type', 'campaign_id', 'campaign_name', 'ad_group_id', 'ad_group_name', 'target_id', 'targeting_expression_type', 'targeting_expression_value', 'keyword_id', 'keyword_text', 'match_type', 'display_change_text', 'remark', 'marketplace_id', 'profile_id', 'marketplace_name'], 'safe'],
            [['old_bid', 'new_bid', 'old_budget', 'new_budget'], 'number'],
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
        $query = AdvAppliedRuleLogs::find();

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
            'date' => $this->date,
            'master_rule_id' => $this->master_rule_id,
            'rule_id' => $this->rule_id,
            'old_bid' => $this->old_bid,
            'new_bid' => $this->new_bid,
            'old_budget' => $this->old_budget,
            'new_budget' => $this->new_budget,
            'status' => $this->status,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
        ]);

        $query->andFilterWhere(['like', 'rule_type', $this->rule_type])
            ->andFilterWhere(['like', 'advertising_type', $this->advertising_type])
            ->andFilterWhere(['like', 'campaign_id', $this->campaign_id])
            ->andFilterWhere(['like', 'campaign_name', $this->campaign_name])
            ->andFilterWhere(['like', 'ad_group_id', $this->ad_group_id])
            ->andFilterWhere(['like', 'ad_group_name', $this->ad_group_name])
            ->andFilterWhere(['like', 'target_id', $this->target_id])
            ->andFilterWhere(['like', 'targeting_expression_type', $this->targeting_expression_type])
            ->andFilterWhere(['like', 'targeting_expression_value', $this->targeting_expression_value])
            ->andFilterWhere(['like', 'keyword_id', $this->keyword_id])
            ->andFilterWhere(['like', 'keyword_text', $this->keyword_text])
            ->andFilterWhere(['like', 'match_type', $this->match_type])
            ->andFilterWhere(['like', 'display_change_text', $this->display_change_text])
            ->andFilterWhere(['like', 'remark', $this->remark])
            ->andFilterWhere(['like', 'marketplace_id', $this->marketplace_id])
            ->andFilterWhere(['like', 'profile_id', $this->profile_id])
            ->andFilterWhere(['like', 'marketplace_name', $this->marketplace_name]);

        return $dataProvider;
    }
}
