<?php

use yii\db\Migration;

/**
 * Handles the creation of table `{{%country}}`.
 */
class m240323_100105_create_country_table extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->createTable('{{%country}}', [
            'id' => $this->primaryKey(),
            'country_name' =>$this->string(50)->null(),
            'ISO2' =>$this->string(50)->null(),
            'ISO3' =>$this->string(50)->null(),
            'top_level_domain' =>$this->string(50)->null(),
            'fips' =>$this->string(50)->null(),
            'iso_numeric' =>$this->integer(11)->null(),
            'geo_name_id' =>$this->string(50)->null(),
            'e164' =>$this->integer(11)->null(),
            'phone_code' =>$this->string(50)->null(),
            'continent' =>$this->string(50)->null(),
            'capital' =>$this->string(50)->null(),
            'time_zone_in_capital' =>$this->string(50)->null(),
            'currency' =>$this->string(50)->null(),
            'language_codes' =>$this->text(),
            'languages' =>$this->text(),
            'area_km2' =>$this->integer(11)->null(),
            'internet_hosts' =>$this->string(50)->null(),
            'internet_users' =>$this->string(50)->null(),
            'phones_mobile' =>$this->string(50)->null(),
            'phones_landline' =>$this->string(50)->null(),
            'gdp' =>$this->string(50)->null(),
            'created_at'=> $this->bigInteger(20)->null()->defaultValue(null),
            'updated_at'=> $this->bigInteger(20)->null()->defaultValue(null),
        ]);
    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        $this->dropTable('{{%country}}');
    }
}
