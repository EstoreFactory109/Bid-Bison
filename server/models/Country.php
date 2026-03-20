<?php

namespace app\models;

use Yii;

/**
 * This is the model class for table "country".
 *
 * @property int $id
 * @property string|null $country_name
 * @property string|null $ISO2
 * @property string|null $ISO3
 * @property string|null $top_level_domain
 * @property string|null $fips
 * @property int|null $iso_numeric
 * @property string|null $geo_name_id
 * @property int|null $e164
 * @property string|null $phone_code
 * @property string|null $continent
 * @property string|null $capital
 * @property string|null $time_zone_in_capital
 * @property string|null $currency
 * @property string|null $language_codes
 * @property string|null $languages
 * @property int|null $area_km2
 * @property string|null $internet_hosts
 * @property string|null $internet_users
 * @property string|null $phones_mobile
 * @property string|null $phones_landline
 * @property string|null $gdp
 * @property string|null $created_at
 * @property string|null $updated_at
 */
class Country extends \yii\db\ActiveRecord
{
    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'country';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['iso_numeric', 'e164', 'area_km2'], 'integer'],
            [['created_at', 'updated_at'], 'safe'],
            [['country_name'], 'string', 'max' => 32],
            [['ISO2', 'top_level_domain', 'fips'], 'string', 'max' => 2],
            [['ISO3'], 'string', 'max' => 3],
            [['geo_name_id'], 'string', 'max' => 7],
            [['phone_code'], 'string', 'max' => 19],
            [['continent', 'currency'], 'string', 'max' => 13],
            [['capital'], 'string', 'max' => 20],
            [['time_zone_in_capital'], 'string', 'max' => 30],
            [['language_codes'], 'string', 'max' => 89],
            [['languages'], 'string', 'max' => 489],
            [['internet_hosts', 'internet_users', 'phones_landline'], 'string', 'max' => 9],
            [['phones_mobile'], 'string', 'max' => 10],
            [['gdp'], 'string', 'max' => 14],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'country_name' => 'Country Name',
            'ISO2' => 'Iso2',
            'ISO3' => 'Iso3',
            'top_level_domain' => 'Top Level Domain',
            'fips' => 'Fips',
            'iso_numeric' => 'Iso Numeric',
            'geo_name_id' => 'Geo Name ID',
            'e164' => 'E164',
            'phone_code' => 'Phone Code',
            'continent' => 'Continent',
            'capital' => 'Capital',
            'time_zone_in_capital' => 'Time Zone In Capital',
            'currency' => 'Currency',
            'language_codes' => 'Language Codes',
            'languages' => 'Languages',
            'area_km2' => 'Area Km2',
            'internet_hosts' => 'Internet Hosts',
            'internet_users' => 'Internet Users',
            'phones_mobile' => 'Phones Mobile',
            'phones_landline' => 'Phones Landline',
            'gdp' => 'Gdp',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
        ];
    }
}
