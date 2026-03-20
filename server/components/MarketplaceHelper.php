<?php


namespace app\components;


use yii\base\Component;
use yii\helpers\ArrayHelper;

class MarketplaceHelper extends Component
{
    public static function getMarketplaceList($marketplaceId =null)
    {
        $marketplaceData = [
            [
                'id' => 'A2Q3Y263D00KWC',
                'name' => 'Brazil',
                'url' => 'https://sellingpartnerapi-na.amazon.com',
                'region' => 'North America',
                'region_name' =>'us-east-1',
                'sales_channel' => 'Amazon.com.br',
                'sellercentral_url' => 'https://sellercentral.amazon.com.br',
                'country_code' => 'BR',
                'currency_code' => 'BRL'
            ],
            [
                'id' => 'A2EUQ1WTGCTBG2',
                'name' => 'Canada',
                'url' => 'https://sellingpartnerapi-na.amazon.com',
                'region' => 'North America',
                'region_name' =>'us-east-1',
                'sales_channel' => 'Amazon.ca',
                'flag' => null,
                'sellercentral_url' => 'https://sellercentral.amazon.com',
                'country_code' => 'CA',
                'currency_code' => 'CAD'
            ],
            [
                'id' => 'A1AM78C64UM0Y8',
                'name' => 'Mexico',
                'url' => 'https://sellingpartnerapi-na.amazon.com',
                'region' => 'North America',
                'region_name' =>'us-east-1',
                'sales_channel' => 'Amazon.com.mx',
                'flag' => null,
                'sellercentral_url' => 'https://sellercentral.amazon.com',
                'country_code' => 'MX',
                'currency_code' => 'MXN'
            ],
            [
                'id' => 'ATVPDKIKX0DER',
                'name' => 'USA',
                'url' => 'https://sellingpartnerapi-na.amazon.com',
                'region' => 'North America',
                'region_name' =>'us-east-1',
                'sales_channel' => 'Amazon.com',
                'flag' => null,
                'sellercentral_url' => 'https://sellercentral.amazon.com',
                'country_code' => 'US',
                'currency_code' => 'USD'
            ],
            [
                'id' => 'A2VIGQ35RCS4UG',
                'name' => 'United Arab Emirates',
                'url' => 'https://sellingpartnerapi-eu.amazon.com',
                'region' => 'Europe',
                'region_name' =>'eu-west-1',
                'sales_channel' => 'Amazon.ae',
                'flag' => null,
                'sellercentral_url' => 'https://sellercentral.amazon.ae',
                'country_code' => 'AE',
                'currency_code' => 'AED'
            ],
            [
                'id' => 'A1PA6795UKMFR9',
                'name' => 'Germany',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe',
                'region_name' =>'eu-west-1',
                'sales_channel' => 'Amazon.de',
                'flag' =>null,
                'sellercentral_url' => 'https://sellercentral.amazon.co.uk',
                'country_code' => 'DE',
                'currency_code' => 'EUR'
            ],
            [
                'id' => 'A1RKKUPIHCS9HS',
                'name' => 'Spain',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe',
                'region_name' =>'eu-west-1',
                'sales_channel' => 'Amazon.es',
                'flag' => null,
                'sellercentral_url' => 'https://sellercentral.amazon.co.uk',
                'country_code' => 'ES',
                'currency_code' => 'EUR'
            ],
            [
                'id' => 'A13V1IB3VIYZZH',
                'name' => 'France',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe',
                'region_name' =>'eu-west-1',
                'sales_channel' => 'Amazon.fr',
                'flag' => null,
                'sellercentral_url' => 'https://sellercentral.amazon.co.uk',
                'country_code' => 'FR',
                'currency_code' => 'EUR'
            ],
            [
                'id' => 'AMEN7PMS3EDWL',
                'name' => 'Belgium',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe',
                'region_name' =>'eu-west-1',
                'sales_channel' => 'Amazon.be',
                'flag' => null,
                'sellercentral_url' => 'https://sellercentral.amazon.co.uk',
                'country_code' => null,
                'currency_code' => null
            ],
            [
                'id' => 'A1F83G8C2ARO7P',
                'name' => 'United Kingdom',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe',
                'region_name' =>'eu-west-1',
                'sales_channel' => 'Amazon.uk',
                'flag' => null,
                'sellercentral_url' => 'https://sellercentral.amazon.co.uk',
                'country_code' => 'UK',
                'currency_code' => 'EUR'
            ],
            [
                'id' => 'A21TJRUUN4KGV',
                'name' => 'India',
                'url' => 'https://mws.amazonservices.in/',
                'region' => 'Europe',
                'region_name' =>'eu-west-1',
                'sales_channel' => 'Amazon.in',
                'flag' => null,
                'sellercentral_url' => 'https://sellercentral.amazon.in',
                'country_code' => null,
                'currency_code' => null
            ],
            [
                'id' => 'APJ6JRA9NG5V4',
                'name' => 'Italy',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe',
                'region_name' =>'eu-west-1',
                'sales_channel' => 'Amazon.it',
                'flag' => null,
                'sellercentral_url' => 'https://sellercentral.amazon.co.uk',
                'country_code' => 'IT',
                'currency_code' => 'EUR'
            ],
            [
                'id' => 'A1805IZSGTT6HS',
                'name' => 'Netherlands',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe',
                'region_name' =>'eu-west-1',
                'sales_channel' => 'Amazon.nl',
                'flag' => null,
                'sellercentral_url' => 'https://sellercentral.amazon.co.uk',
                'country_code' => 'NL',
                'currency_code' => 'EUR'
            ],
            [
                'id' => 'A2NODRKZP88ZB9',
                'name' => 'Sweden',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe',
                'region_name' =>'eu-west-1',
                'sales_channel' => 'Amazon.se',
                'flag' => null,
                'sellercentral_url' => 'https://sellercentral.amazon.co.uk',
                'country_code' => 'SE',
                'currency_code' => 'SEK'
            ],
            [
                'id' => 'AE08WJ6YKNBMC',
                'name' => 'South Africa',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe',
                'region_name' =>'eu-west-1',
                'sales_channel' => 'Amazon.za',
                'flag' => null,
                'sellercentral_url' => 'https://sellercentral.amazon.co.uk',
                'country_code' => null,
                'currency_code' => null
            ],
            [
                'id' => 'A1C3SOZRARQ6R3',
                'name' => 'Poland',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe',
                'region_name' =>'eu-west-1',
                'sales_channel' => 'Amazon.pl',
                'flag' => null,
                'sellercentral_url' => 'https://sellercentral.amazon.co.uk',
                'country_code' => 'PL',
                'currency_code' => 'PLN'
            ],
            [
                'id' => 'ARBP9OOSHTCHU',
                'name' => 'Egypt',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe',
                'region_name' =>'eu-west-1',
                'sales_channel' => 'Amazon.eg',
                'flag' => null,
                'sellercentral_url' => 'https://sellercentral.amazon.co.uk',
                'country_code' => null,
                'currency_code' => null
            ],

            [
                'id' => 'A17E79C6D8DWNP',
                'name' => 'Saudi Arabia',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe',
                'region_name' =>'eu-west-1',
                'sales_channel' => 'Amazon.sa',
                'flag' => null,
                'sellercentral_url' => 'https://sellercentral.amazon.co.uk',
                'country_code' => null,
                'currency_code' => null
            ],
            [
                'id' => 'A33AVAJ2PDY3EV',
                'name' => 'Turkey',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe',
                'region_name' =>'eu-west-1',
                'sales_channel' => 'Amazon.tr',
                'flag' => null,
                'sellercentral_url' => 'https://sellercentral.amazon.com.tr',
                'country_code' => 'TR',
                'currency_code' => 'TRY'
            ],
            [
                'id' => 'A19VAU5U5O7RUS',
                'name' => 'Singapore',
                'url' => 'https://sellingpartnerapi-fe.amazon.com',
                'region' => 'Far East',
                'region_name' =>'eu-west-2',
                'sales_channel' => 'Amazon.sg',
                'flag' => null,
                'sellercentral_url' => 'https://sellercentral.amazon.com.sg',
                'country_code' => 'SG',
                'currency_code' => 'SGD'
            ],
            [
                'id' => 'A39IBJ37TRP1C6',
                'name' => 'Australia',
                'url' => 'https://sellingpartnerapi-fe.amazon.com',
                'region' => 'Far East',
                'region_name' =>'eu-west-2',
                'sales_channel' => 'Amazon.au',
                'flag' => null,
                'sellercentral_url' => 'https://sellercentral.amazon.com.au',
                'country_code' => 'AU',
                'currency_code' => 'AUD'
            ],
            [
                'id' => 'A1VC38T7YXB528',
                'name' => 'Japan',
                'url' => 'https://sellingpartnerapi-fe.amazon.com',
                'region' => 'Far East',
                'region_name' =>'eu-west-2',
                'sales_channel' => 'Amazon.jp',
                'flag' => null,
                'sellercentral_url' => 'https://sellercentral.amazon.com.jp',
                'country_code' => 'JP',
                'currency_code' => 'JPY'
            ],

        ];
        if($marketplaceId){
            $key = array_search($marketplaceId, array_column($marketplaceData, 'id'));
            if($key !== false) {
                return [
                    'name' => $marketplaceData[$key]['name'],
                    'url' => $marketplaceData[$key]['url'],
                    'region_name' => $marketplaceData[$key]['region_name'],
                    'region' => $marketplaceData[$key]['region'],
                    'sales_channel' => $marketplaceData[$key]['sales_channel'],
                    'sellercentral_url' => $marketplaceData[$key]['sellercentral_url'],
                ];
            } else {
                return null;
            }
        }else{
            return $marketplaceData;
        }

    }
    public static function getChannelName($marketplaceId =null)
    {
        $marketplaceData =
            [
                'A2EUQ1WTGCTBG2' => 'Amazon.ca',
                'ATVPDKIKX0DER'  =>'Amazon.com',
                'A1AM78C64UM0Y8'  =>'Amazon.com.mx',
                'A2Q3Y263D00KWC' => 'Amazon.com.br',
                'A1RKKUPIHCS9HS' => 'Amazon.es',
                'A1F83G8C2ARO7P' => 'Amazon.co.uk',
                'A13V1IB3VIYZZH' => 'Amazon.fr',
                'AMEN7PMS3EDWL' => 'Amazon.be',
                'A1805IZSGTT6HS' => 'Amazon.nl',
                'A1PA6795UKMFR9' => 'Amazon.de',
                'APJ6JRA9NG5V4' => 'Amazon.it',
                'A2NODRKZP88ZB9' => 'Amazon.se',
                'AE08WJ6YKNBMC' => 'Amazon.za',
                'A1C3SOZRARQ6R3' => 'Amazon.pl',
                'ARBP9OOSHTCHU' => 'Amazon.eg',
                'A33AVAJ2PDY3EV' => 'Amazon.com.tr',
                'A17E79C6D8DWNP' => 'Amazon.sa',
                'A2VIGQ35RCS4UG' => 'Amazon.ae',
                'A21TJRUUN4KGV' => 'Amazon.in',
                'A19VAU5U5O7RUS' => 'Amazon.sg',
                'A39IBJ37TRP1C6' => 'Amazon.com.au',
                'A1VC38T7YXB528' => 'Amazon.co.jp'
            ];
        return isset($marketplaceData[$marketplaceId]) ? $marketplaceData[$marketplaceId]:null;

    }
    /**
     * get Marketplace Details and flag
     * @param null $marketplaceId
     * @param bool $flagIcon
     * @return array|null
     */
    public static function getMarketplaceIds($marketplaceId=null, $flagIcon=false)
    {
        $data = [
            [
                'id' => 'A2Q3Y263D00KWC',
                'name' => 'Brazil',
                'url' => 'https://mws.amazonservices.com/',
                'region' => 'North America Region',
                'sales_channel' => 'Amazon.com.br',
                'flag' => null,
            ],
            [
                'id' => 'A2EUQ1WTGCTBG2',
                'name' => 'Canada',
                'url' => 'https://mws.amazonservices.ca/',
                'region' => 'North America Region',
                'sales_channel' => 'Amazon.ca',
                'flag' => null, //('@web').'/assets_ea_theme/flags/canada.png',
            ],
            [
                'id' => 'A1AM78C64UM0Y8',
                'name' => 'Mexico',
                'url' => 'https://mws.amazonservices.com.mx/',
                'region' => 'North America Region',
                'sales_channel' => 'Amazon.com.mx',
                'flag' => null, // Yii::getAlias('@web').'/assets_ea_theme/flags/mexico.png',
            ],
            [
                'id' => 'ATVPDKIKX0DER',
                'name' => 'USA',
                'url' => 'https://mws.amazonservices.com/',
                'region' => 'North America Region',
                'sales_channel' => 'Amazon.com',
                'flag' => null, // Yii::getAlias('@web').'/assets_ea_theme/flags/united-states-of-america.png',
            ],
            [
                'id' => 'A2VIGQ35RCS4UG',
                'name' => 'United Arab Emirates (U.A.E.)',
                'url' => 'https://mws.amazonservices.ae/',
                'region' => 'Europe Region',
                'sales_channel' => 'Amazon.ae',
                'flag' => null, // Yii::getAlias('@web').'/assets_ea_theme/flags/united-arab-emirates.png',
            ],
            [
                'id' => 'A1PA6795UKMFR9',
                'name' => 'Germany',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe Region',
                'sales_channel' => 'Amazon.de',
                'flag' => null, // Yii::getAlias('@web').'/assets_ea_theme/flags/germany.png',
            ],
            [
                'id' => 'A1RKKUPIHCS9HS',
                'name' => 'Spain',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe Region',
                'sales_channel' => 'Amazon.es',
                'flag' => null, // Yii::getAlias('@web').'/assets_ea_theme/flags/spain.png',
            ],
            [
                'id' => 'A13V1IB3VIYZZH',
                'name' => 'France',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe Region',
                'sales_channel' => 'Amazon.fr',
                'flag' => null, // Yii::getAlias('@web').'/assets_ea_theme/flags/france.png',
            ],
            [
                'id' => 'A1F83G8C2ARO7P',
                'name' => 'UK',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe Region',
                'sales_channel' => 'Amazon.uk',
                'flag' => null, // Yii::getAlias('@web').'/assets_ea_theme/flags/united-kingdom.png',
            ],
            [
                'id' => 'A21TJRUUN4KGV',
                'name' => 'India',
                'url' => 'https://mws.amazonservices.in/',
                'region' => 'Europe Region',
                'sales_channel' => 'Amazon.in',
                'flag' => null, // Yii::getAlias('@web').'/assets_ea_theme/flags/india.png',
            ],
            [
                'id' => 'APJ6JRA9NG5V4',
                'name' => 'Italy',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe Region',
                'sales_channel' => 'Amazon.it',
                'flag' => null, // Yii::getAlias('@web').'/assets_ea_theme/flags/italy.png',
            ],
            [
                'id' => 'A1805IZSGTT6HS',
                'name' => 'Netherlands',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe Region',
                'sales_channel' => 'Amazon.nl',
                'flag' => null, // Yii::getAlias('@web').'/assets_ea_theme/flags/italy.png',
            ],
            [
                'id' => 'A17E79C6D8DWNP',
                'name' => 'Saudi Arabia',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe Region',
                'sales_channel' => 'Amazon.sa',
                'flag' => null,
            ],
            [
                'id' => 'A33AVAJ2PDY3EV',
                'name' => 'Turkey',
                'url' => 'https://mws-eu.amazonservices.com/',
                'region' => 'Europe Region',
                'sales_channel' => 'Amazon.tr',
                'flag' => null, // Yii::getAlias('@web').'/assets_ea_theme/flags/turkey.png',
            ],
            [
                'id' => 'A19VAU5U5O7RUS',
                'name' => 'Singapore',
                'url' => 'https://mws-fe.amazonservices.com/',
                'region' => 'Far East Region',
                'sales_channel' => 'Amazon.sg',
                'flag' => null,
            ],
            [
                'id' => 'A39IBJ37TRP1C6',
                'name' => 'Australia',
                'url' => 'https://mws.amazonservices.com.au/',
                'region' => 'Far East Region',
                'sales_channel' => 'Amazon.au',
                'flag' => null,
            ],
            [
                'id' => 'A1VC38T7YXB528',
                'name' => 'Japan',
                'url' => 'https://mws.amazonservices.jp/',
                'region' => 'Far East Region',
                'sales_channel' => 'Amazon.jp',
                'flag' => null,
            ],
            [
                'id' => 'AAHKV2X7AFYLW',
                'name' => 'China',
                'url' => 'https://mws.amazonservices.com.cn/',
                'region' => 'China Region',
                'sales_channel' => 'Amazon.cn',
                'flag' => null,
            ],
        ];

        if($flagIcon) {
            $key = array_search($marketplaceId, array_column($data, 'id'));
            if($key !== false) {
                return $data[$key]['flag'];
            } else {
                return null;
            }
        } else {
            if($marketplaceId) {
                $key = array_search($marketplaceId, array_column($data, 'id'));
                if($key !== false) {
                    return [
                        'name' => $data[$key]['name'],
                        'url' => $data[$key]['url'],
                        'flag' => $data[$key]['flag'],
                        'sales_channel' => $data[$key]['sales_channel'],
                    ];
                } else {
                    return null;
                }
            }
        }

        return ArrayHelper::map($data, 'id', 'name', 'region');
    }

    public static function getMarketPlaceIdByChannelName($channelName =null)
    {
        $marketplaceData =
            [
                'Amazon.ca' => 'A2EUQ1WTGCTBG2',
                'Amazon.com' => 'ATVPDKIKX0DER',
                'Amazon.com.mx' => 'A1AM78C64UM0Y8',
                'Amazon.com.br' => 'A2Q3Y263D00KWC',
                'Amazon.es' => 'A1RKKUPIHCS9HS',
                'Amazon.co.uk' => 'A1F83G8C2ARO7P',
                'Amazon.fr' => 'A13V1IB3VIYZZH',
                'Amazon.be' => 'AMEN7PMS3EDWL',
                'Amazon.nl' => 'A1805IZSGTT6HS',
                'Amazon.de' => 'A1PA6795UKMFR9',
                'Amazon.it' => 'APJ6JRA9NG5V4',
                'Amazon.se' => 'A2NODRKZP88ZB9',
                'Amazon.za' => 'AE08WJ6YKNBMC',
                'Amazon.pl' => 'A1C3SOZRARQ6R3',
                'Amazon.eg' => 'ARBP9OOSHTCHU',
                'Amazon.com.tr' => 'A33AVAJ2PDY3EV',
                'Amazon.sa' => 'A17E79C6D8DWNP',
                'Amazon.ae' => 'A2VIGQ35RCS4UG',
                'Amazon.in' => 'A21TJRUUN4KGV',
                'Amazon.sg' => 'A19VAU5U5O7RUS',
                'Amazon.com.au' => 'A39IBJ37TRP1C6',
                'Amazon.co.jp' => 'A1VC38T7YXB528',
                'Non-Amazon' => null,
            ];
        return isset($marketplaceData[$channelName]) ? $marketplaceData[$channelName]:null;

    }

    public static function getMarketPlaceNameBySalesChannel($salesChannel =null)
    {
        $marketplaceNameData =
            [
                'Amazon.ca' => 'Canada',
                'Amazon.com' => 'USA',
                'Amazon.com.mx' => 'Mexico',
                'Amazon.com.br' => 'Brazil',
                'Amazon.es' => 'Spain',
                'Amazon.co.uk' => 'UK',
                'Amazon.fr' => 'France',
                'Amazon.be' => 'Belgium',
                'Amazon.nl' => 'Netherlands',
                'Amazon.de' => 'Germany',
                'Amazon.it' => 'Italy',
                'Amazon.se' => 'Sweden',
                'Amazon.za' => 'ZA',
                'Amazon.pl' => 'Poland',
                'Amazon.eg' => 'Egypt',
                'Amazon.com.tr' => 'Turkey',
                'Amazon.sa' => 'SA',
                'Amazon.ae' => 'AE',
                'Amazon.in' => 'India',
                'Amazon.sg' => 'Singapore',
                'Amazon.com.au' => 'Australia',
                'Amazon.co.jp' => 'Japan',
                'Non-Amazon' => null,
            ];
        return isset($marketplaceNameData[$salesChannel]) ? $marketplaceNameData[$salesChannel]:null;

    }

    public static function getMarketplaceByRegion($region)
    {
        $sellingRegionMarketplace = [
            'us-east-1' => [
                'A2EUQ1WTGCTBG2' => [
                    "name" => 'Canada',
                    "url" => 'https://sellercentral.amazon.ca',
                ],
                'ATVPDKIKX0DER' => [
                    "name" => 'USA',
                    "url" => 'https://sellercentral.amazon.com',
                ],
                'A1AM78C64UM0Y8' => [
                    "name" => 'Mexico',
                    "url" => 'https://sellercentral.amazon.com.mx',
                ],
                'A2Q3Y263D00KWC' => [
                    "name" => 'Brazil',
                    "url" => 'https://sellercentral.amazon.com.br'
                ],
            ],
            'eu-west-1' => [
                'A1RKKUPIHCS9HS' => [
                    "name" => 'Spain',
                    "url" => 'https://sellercentral-europe.amazon.com'
                ],
                'A1F83G8C2ARO7P' => [
                    "name" => 'United Kingdom',
                    "url" => 'https://sellercentral-europe.amazon.com'
                ],
                'A13V1IB3VIYZZH' => [
                    "name" => 'France',
                    "url" => 'https://sellercentral-europe.amazon.com'
                ],
                'A1805IZSGTT6HS' => [
                    "name" => 'Netherlands',
                    "url" => 'https://sellercentral.amazon.nl'
                ],
                'A1PA6795UKMFR9' => [
                    "name" => 'Germany',
                    "url" => 'https://sellercentral-europe.amazon.com'
                ],
                'APJ6JRA9NG5V4' => [
                    "name" => 'Italy',
                    "url" => 'https://sellercentral-europe.amazon.com'
                ],
                'A2NODRKZP88ZB9' => [
                    "name" => 'Sweden',
                    "url" => 'https://sellercentral.amazon.se'
                ],
                'A1C3SOZRARQ6R3' => [
                    "name" => 'Poland',
                    "url" => 'https://sellercentral.amazon.pl'
                ],
                'ARBP9OOSHTCHU' => [
                    "name" => 'Egypt',
                    "url" => 'https://sellercentral.amazon.eg'
                ],
                'A33AVAJ2PDY3EV' => [
                    "name" => 'Turkey',
                    "url" => 'https://sellercentral.amazon.com.tr'
                ],
                'A17E79C6D8DWNP' => [
                    "name" => 'Saudi Arabia',
                    "url" => 'https://sellercentral.amazon.com.sa'
                ],
                'A2VIGQ35RCS4UG' => [
                    "name" => 'United Arab Emirates',
                    "url" => 'https://sellercentral.amazon.ae'
                ],
                'A21TJRUUN4KGV' => [
                    "name" => 'India',
                    "url" => 'https://sellercentral.amazon.in'
                ],
            ],
            'us-west-2' => [
                'A19VAU5U5O7RUS' => [
                    "name" => 'Singapore',
                    "url" => 'https://sellercentral.amazon.sg'
                ],
                'A39IBJ37TRP1C6' => [
                    "name" => 'Australia',
                    "url" => 'https://sellercentral.amazon.com.au'
                ],
                'A1VC38T7YXB528' => [
                    "name" => 'Japan',
                    "url" => 'https://sellercentral.amazon.co.jp'
                ],
            ]
        ];
        return isset($sellingRegionMarketplace[$region]) ? $sellingRegionMarketplace[$region]:[];
    }

    public static function getSellingRegion(){
        $sellingRegion = [
            'us-east-1' => ['name' =>'North America', 'url' => 'https://sellercentral.amazon.com'],
            'eu-west-1' => ['name' =>'Europe', 'url' => 'https://sellercentral.amazon.co.uk'],
            'us-west-2' => ['name' =>'Far East', 'url' =>'https://sellercentral.amazon.com.jp'],
        ];
        return $sellingRegion;
    }

    public static function getRegionByMarketplace($region){
        $sellingRegion = [
            'us-east-1' => [
                'A2EUQ1WTGCTBG2' => 'Canada',
                'ATVPDKIKX0DER' => 'USA',
                'A1AM78C64UM0Y8' => 'Mexico',
                'A2Q3Y263D00KWC' => 'Brazil'
            ],
            'eu-west-1' => [
                'A1RKKUPIHCS9HS' => 'Spain',
                'A1F83G8C2ARO7P' => 'United Kingdom',
                'A13V1IB3VIYZZH' => 'France',
                'AMEN7PMS3EDWL' => 'Belgium',
                'A1805IZSGTT6HS' => 'Netherlands',
                'A1PA6795UKMFR9' => 'Germany',
                'APJ6JRA9NG5V4' => 'Italy',
                'A2NODRKZP88ZB9' => 'Sweden',
                'AE08WJ6YKNBMC' => 'South Africa',
                'A1C3SOZRARQ6R3' => 'Poland',
                'ARBP9OOSHTCHU' => 'Egypt',
                'A33AVAJ2PDY3EV' => 'Turkey',
                'A17E79C6D8DWNP' => 'Saudi Arabia',
                'A2VIGQ35RCS4UG' => 'United Arab Emirates',
                'A21TJRUUN4KGV' => 'India',
            ],
            'us-west-2' => [
                'A19VAU5U5O7RUS' => 'Singapore',
                'A39IBJ37TRP1C6' => 'Australia',
                'A1VC38T7YXB528' => 'Japan',
            ]
        ];
        return isset($sellingRegion[$region]) ? $sellingRegion[$region]:[];
    }

    /**
     * Get timezone by marketplace
     * @param null $marketplaceId
     * @return mixed|null
     */
    public function getTimezoneWordByMarketplaceId($marketplaceId = null)
    {
        $timezoneList = [
            'A2EUQ1WTGCTBG2' => "America/Los_Angeles",  //Canada
            'ATVPDKIKX0DER' => "America/Los_Angeles", // Pacific Time (PT) - United States of America
            'A1AM78C64UM0Y8' => "America/Chicago", // Central Time (CT) - Mexico
            'A2Q3Y263D00KWC' => "America/Sao_Paulo", // Brasília Time (BRT) - Brazil
            'A1RKKUPIHCS9HS' => "Europe/Berlin", // Spain
            'A1F83G8C2ARO7P' => "Etc/GMT", // Greenwich Mean Time (GMT) - United Kingdom
            'A13V1IB3VIYZZH' => "Europe/Berlin", // France
            'AMEN7PMS3EDWL' => "Europe/Brussels", // (CET or CEST) - Belgium
            'A1805IZSGTT6HS' => "Europe/Berlin", // Netherlands
            'A1PA6795UKMFR9' => "Europe/Berlin", // Central European Time (CET) - Germany
            'APJ6JRA9NG5V4' => "Europe/Berlin", // (CET or CEST) - Italy
            'A2NODRKZP88ZB9' => "Europe/Stockholm", // (CET or CEST) - Sweden
            'AE08WJ6YKNBMC' => "Africa/Johannesburg", // (SAST) - South Africa
            'A1C3SOZRARQ6R3' => "Europe/Warsaw", // (CET or CEST) - Poland
            'ARBP9OOSHTCHU' => "Africa/Cairo", // (EET or EEST) - Egypt
            'A33AVAJ2PDY3EV' => "Europe/Istanbul", // (TRT) - Turkey
            'A17E79C6D8DWNP' => "Asia/Riyadh", // Arabian Standard Time (AST) - Saudi Arabia
            'A2VIGQ35RCS4UG' => "Asia/Dubai", // Gulf Standard Time (GST) - United Arab Emirates
            'A21TJRUUN4KGV' => "Asia/Kolkata", // Indian Standard Time (IST) - India
            'A19VAU5U5O7RUS' => "Asia/Singapore", // Singapore Standard Time (SGT) - Singapore
            'A39IBJ37TRP1C6' => "Australia/Sydney", // Australian Eastern Time (AET) - Australia
            'A1VC38T7YXB528' => "Asia/Tokyo", // Japan Standard Time (JST) - Japan
        ];
        $timezone = isset($timezoneList[$marketplaceId]) ? $timezoneList[$marketplaceId] : "UTC";
        return $timezone;
    }

}