<?php
namespace app\components;

use League\CLImate\CLImate;
use Yii;
use yii\base\Component;

class ClimateHelper extends Component
{
    /**
     * @return CLImate
     */
    public function climate()
    {
        try {
            return (new CLImate());
        } catch (\Exception $e) {
            print_r('Something went wrong while creating CLImate object. Error: '.$e->getMessage());
            die();
        }
    }
}
?>
