<?php

namespace app\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;
use app\models\PaymentBillingNotification;

/**
 * PaymentBillingNotificationSearch represents the model behind the search form of `app\models\PaymentBillingNotification`.
 */
class PaymentBillingNotificationSearch extends PaymentBillingNotification
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'priority', 'title', 'status', 'created_at', 'updated_at'], 'integer'],
            [['severity', 'payment_due_date', 'suspension_date', 'impact', 'description', 'notification_name'], 'safe'],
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
        $query = PaymentBillingNotification::find();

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
            'priority' => $this->priority,
            'title' => $this->title,
            'status' => $this->status,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
        ]);

        $query->andFilterWhere(['like', 'severity', $this->severity])
            ->andFilterWhere(['like', 'payment_due_date', $this->payment_due_date])
            ->andFilterWhere(['like', 'suspension_date', $this->suspension_date])
            ->andFilterWhere(['like', 'impact', $this->impact])
            ->andFilterWhere(['like', 'description', $this->description])
            ->andFilterWhere(['like', 'notification_name', $this->notification_name]);

        return $dataProvider;
    }
}
