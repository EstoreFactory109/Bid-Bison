<?php

namespace app\modules\advertising\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;
use app\modules\advertising\models\MasterRuleData;

/**
 * MasterRuleDataSearch represents the model behind the search form of `app\modules\advertising\models\MasterRuleData`.
 */
class MasterRuleDataSearch extends MasterRuleData
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'next_execution_time', 'previous_execution_time', 'created_at', 'updated_at', 'status'], 'integer'],
            [['name', 'campaign_list', 'rule_type', 'rule_status', 'marketplace_name', 'marketplace_id', 'sub_rule_list', 'rule_name'], 'safe'],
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
        $query = MasterRuleData::find();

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
            'rule_status' => $this->rule_status,
            'next_execution_time' => $this->next_execution_time,
            'previous_execution_time' => $this->previous_execution_time,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
            'status' => $this->status,
        ]);

        $query->andFilterWhere(['like', 'name', $this->name])
            ->andFilterWhere(['like', 'name', $this->rule_name])
            ->andFilterWhere(['like', 'campaign_list', $this->campaign_list])
            ->andFilterWhere(['like', 'rule_type', $this->rule_type])
            ->andFilterWhere(['like', 'marketplace_name', $this->marketplace_name])
            ->andFilterWhere(['like', 'marketplace_id', $this->marketplace_id]);

        return $dataProvider;
    }
}
