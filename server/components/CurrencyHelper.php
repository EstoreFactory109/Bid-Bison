<?php

namespace app\components;


use imanilchaudhari\CurrencyConverter\CurrencyConverter;

class CurrencyHelper
{
    public static function getCurrencySign()
    {
        $currency = [
            'USD' => '$',
            'CAD' => '$',
            'MXN' => '$',
            'EUR' => '€',
            'GBP' => '£'
        ];
        return $currency;
    }

    public function getCurrencyCode($marketplaceId)
    {

        $currencyCodes = [
            'A2EUQ1WTGCTBG2' => 'CAD',
            'ATVPDKIKX0DER'  =>'USD',
            'A1AM78C64UM0Y8'  =>'MXN',
            'A2Q3Y263D00KWC' => 'BRL',
            'A1RKKUPIHCS9HS' => 'EUR',
            'A1F83G8C2ARO7P' => 'GBP',
            'A13V1IB3VIYZZH' => 'EUR',
            'AMEN7PMS3EDWL' => 'EUR',
            'A1805IZSGTT6HS' => 'EUR',
            'A1PA6795UKMFR9' => 'EUR',
            'APJ6JRA9NG5V4' => 'EUR',
            'A2NODRKZP88ZB9' => 'SEK',
            'AE08WJ6YKNBMC' => 'ZAR',
            'A1C3SOZRARQ6R3' => 'PLN',
            'ARBP9OOSHTCHU' => 'EGP',
            'A33AVAJ2PDY3EV' => 'TRY',
            'A17E79C6D8DWNP' => 'SAR',
            'A2VIGQ35RCS4UG' => 'AED',
            'A21TJRUUN4KGV' => 'INR',
            'A19VAU5U5O7RUS' => 'SGD',
            'A39IBJ37TRP1C6' => 'AUD',
            'A1VC38T7YXB528' => 'JPY'
        ];
        return ($currencyCodes[$marketplaceId]) ? $currencyCodes[$marketplaceId] : 'GBP';
    }

    public static function getCurrencyByMarketplaces($marketplaceId = null)
    {

        $currencyCodes = [
            'A2Q3Y263D00KWC' => 'R$',
            'A2EUQ1WTGCTBG2' => '$',
            'A1AM78C64UM0Y8' => '$',
            'ATVPDKIKX0DER' => '$',
            'A2VIGQ35RCS4UG' => 'د.إ',
            'A1PA6795UKMFR9' => '€',
            'ARBP9OOSHTCHU' => 'EGP',
            'A1RKKUPIHCS9HS' => '€',
            'A13V1IB3VIYZZH' => '€',
            'AMEN7PMS3EDWL' => '€',
            'A1F83G8C2ARO7P' => '£',
            'A21TJRUUN4KGV' => '₹',
            'APJ6JRA9NG5V4' => '€',
            'A1805IZSGTT6HS' => '€',
            'A1C3SOZRARQ6R3' => 'zł',
            'A17E79C6D8DWNP' => '﷼',
            'A2NODRKZP88ZB9' => 'kr',
            'A33AVAJ2PDY3EV' => '₺',
            'A19VAU5U5O7RUS' => '$',
            'A39IBJ37TRP1C6' => '$',
            'A1VC38T7YXB528' => '¥'
        ];
        if ($marketplaceId) {
            return $currencyCodes[$marketplaceId];
        }
        return $currencyCodes;
    }

    public static function getCurrencyByDomain()
    {
        $currencyCodes = [
            '1' => '$',
            '2' => '£',
            '3' => '€',
            '4' => 'F',
            '6' => '$',
            '7' => '€',
            '9' => '€',
            '10' => '₹',
            '11' => '$'
        ];
        return $currencyCodes;
    }

    public static function getCurrencyFormat($value, $currencySign)
    {
        $currencyValue = 0.0;
        $formatValue = (float)$value;
        if ($value) {
            if ($value > 999) {
                $currencyValue = number_format($formatValue);
            } else {
                $currencyValue = number_format($formatValue, 2);
            }
        }


        return $currencySign . $currencyValue;
    }

    public function convertAmount($amount, $currencyFrom, $currencyTo)
    {
        try {
            $req_url = 'https://api.exchangerate-api.com/v4/latest/'.$currencyFrom;
            $response_json = file_get_contents($req_url);
            if(false !== $response_json) {
                $response_object = json_decode($response_json);
                $currencyToAmount = $response_object->rates->$currencyTo;
                $base_price = $amount;
                $price = round(($base_price * $currencyToAmount), 2);
                return $price;
            } else {
                return $amount;
            }
        }
        catch(\Exception $e) {
            return $amount;
        }
    }
}