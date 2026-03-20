<?php

namespace app\components;

/**
 * Class StringHelper
 * @package app\components
 */
class StringHelper
{
    /**
     * generate slug with underscore ( _ )
     * @param $string
     * @return string|string[]|null
     */
    public function slugName($string)
    {
        return str_replace(' ', '_', preg_replace('/[^A-Za-z0-9 ]/', '', strtolower($string)));
    }

    /**
     * Generate string
     * @param int $length
     * @return string
     */
    public function generateString($length = 10)
    {
        $chars = '0123456789abcdefghijklmnopqrstuvwxyz';
        $str = '';
        $max = strlen($chars) - 1;
        for ($i = 0; $i < $length; $i++)
            $str .= $chars[rand(0, $max)];

        return $str;
    }

    public static function removeSpecialChar($str){
        $res =  preg_replace('/[\@\.\;\" "]+/', '', $str);
        //  print_r($res);exit;
        // Returning the result
        return $res;
    }

    /**
     * generate slug with underscore ( _ )
     * @param $string
     * @return string|string[]|null
     */
    public function slugServiceName($string)
    {
        return str_replace(' ', '-', preg_replace('/[^A-Za-z0-9 ]/', '', strtolower($string)));
    }
}