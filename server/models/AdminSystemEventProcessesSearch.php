<?php

namespace app\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;
use app\models\AdminSystemEventProcesses;

/**
 * AdminSystemEventProcessesSearch represents the model behind the search form of `app\models\AdminSystemEventProcesses`.
 */
class AdminSystemEventProcessesSearch extends AdminSystemEventProcesses
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'user_data_scheduler_id', 'priority', 'retry_count', 'is_dependent', 'status', 'created_at', 'updated_at'], 'integer'],
            [['event_date', 'event_name', 'event_type', 'event_status', 'event_details', 'execution_time', 'marketplace', 'marketplace_id', 'note', 'categoryId', 'domainId', 'saleRankRange'], 'safe'],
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
        $query = AdminSystemEventProcesses::find();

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
        if($this->categoryId){
            $query->andFilterWhere(["(JSON_EXTRACT(event_details, '$.categoryId'))" => $this->categoryId]);
        }

        if($this->domainId){
            $query->andFilterWhere(["(JSON_EXTRACT(event_details, '$.domainId'))" => $this->domainId]);
        }

        if($this->saleRankRange){
            list($minSalesRank, $maxSalesRank) = explode('-', $this->saleRankRange);
            $query->andFilterWhere(['>=', "(JSON_EXTRACT(event_details, '$.minSalesRank'))", (int)$minSalesRank]);
            $query->andFilterWhere(['<=', "(JSON_EXTRACT(event_details, '$.maxSalesRank'))", (int)$maxSalesRank]);
        }

        $query->andFilterWhere(['like', 'event_name', $this->event_name])
            ->andFilterWhere(['like', 'event_type', $this->event_type])
            ->andFilterWhere(['like', 'event_status', $this->event_status])
            ->andFilterWhere(['like', 'event_details', $this->event_details])
            ->andFilterWhere(['like', 'execution_time', $this->execution_time])
            ->andFilterWhere(['like', 'marketplace', $this->marketplace])
            ->andFilterWhere(['like', 'marketplace_id', $this->marketplace_id])
            ->andFilterWhere(['like', 'note', $this->note]);

        $query->orderBy(['id' =>SORT_DESC]);

        return $dataProvider;
    }
}
