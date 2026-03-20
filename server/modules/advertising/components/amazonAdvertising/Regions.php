<?php
namespace app\modules\advertising\components\amazonAdvertising;

/**
 * Class Regions
 * @package app\components\amazonAdvertising
 */
class Regions
{
    public $endpoints = [
        "na" => [
            "prod"     => "advertising-api.amazon.com",
            "sandbox"  => "advertising-api-test.amazon.com",
            "tokenUrl" => "api.amazon.com/auth/o2/token"
        ],
        "eu" => [
            "prod"     => "advertising-api-eu.amazon.com",
            "sandbox"  => "advertising-api-test.amazon.com",
            "tokenUrl" => "api.amazon.com/auth/o2/token"
        ],
        "fe" => [
            "prod"     => "advertising-api-fe.amazon.com",
            "sandbox"  => "advertising-api-test.amazon.com",
            "tokenUrl" => "api.amazon.com/auth/o2/token"
        ]
    ];
}
