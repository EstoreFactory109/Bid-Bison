<?php

namespace app\modules\advertising\components;

use yii\base\Component;

class CampaignHelper extends Component
{
    /**
     * get Auto Campaign Type Targets Expressions
     * @param null $shortType
     * @return string|string[]|null
     */
    public static function getAutoCampaignExpressionType($shortType = null)
    {
        $expressionTypeList = [
            "CLOSE_MATCH" => "QUERY_HIGH_REL_MATCHES",
            "LOOSE_MATCH" => "QUERY_BROAD_REL_MATCHES",
            "SUBSTITUTES" => "ASIN_SUBSTITUTE_RELATED",
            "COMPLEMENTS" => "ASIN_ACCESSORY_RELATED",
        ];

        if ($shortType) {
            if (isset($expressionTypeList[$shortType])) {
                return $expressionTypeList[$shortType];
            }
            return null;
        }
        return $expressionTypeList;
    }
}