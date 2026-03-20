<?php

namespace app\modules\advertising\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;
use app\modules\advertising\models\AdvRuleExecutionLogs;

/**
 * AdvRuleExecutionLogsSearch represents the model behind the search form of `app\modules\advertising\models\AdvRuleExecutionLogs`.
 */
class AdvRuleExecutionLogsSearch extends AdvRuleExecutionLogs
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'rule_id', 'master_rule_id', 'created_at', 'updated_at', 'status'], 'integer'],
            [['date', 'rule_name', 'campaign_id', 'campaign_name', 'ad_group_id', 'ad_group_name', 'target_id', 'keyword_id', 'keyword_text', 'message', 'remark', 'marketplace_id', 'profile_id', 'marketplace_name'], 'safe'],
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
        $query = AdvRuleExecutionLogs::find();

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
            'date' => $this->date,
            'rule_id' => $this->rule_id,
            'master_rule_id' => $this->master_rule_id,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
            'status' => $this->status,
        ]);

        $query->andFilterWhere(['like', 'rule_name', $this->rule_name])
            ->andFilterWhere(['like', 'campaign_id', $this->campaign_id])
            ->andFilterWhere(['like', 'campaign_name', $this->campaign_name])
            ->andFilterWhere(['like', 'ad_group_id', $this->ad_group_id])
            ->andFilterWhere(['like', 'ad_group_name', $this->ad_group_name])
            ->andFilterWhere(['like', 'target_id', $this->target_id])
            ->andFilterWhere(['like', 'keyword_id', $this->keyword_id])
            ->andFilterWhere(['like', 'keyword_text', $this->keyword_text])
            ->andFilterWhere(['like', 'message', $this->message])
            ->andFilterWhere(['like', 'remark', $this->remark])
            ->andFilterWhere(['like', 'marketplace_id', $this->marketplace_id])
            ->andFilterWhere(['like', 'profile_id', $this->profile_id])
            ->andFilterWhere(['like', 'marketplace_name', $this->marketplace_name]);

        return $dataProvider;
    }
}
