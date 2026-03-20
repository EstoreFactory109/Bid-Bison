<?php
namespace app\components;

// use PhpOffice\PHPExcel\PHPExcel.php;
use Yii;
use Closure;
use yii\base\Component;
use yii\i18n\Formatter;
use yii\base\InvalidConfigException;
use yii\helpers\Url;
use yii\helpers\Html;
use yii\helpers\Json;
use yii\helpers\ArrayHelper;
use yii\widgets\BaseListView;
use yii\base\Model;
use PHPExcel;
use PHPExcel_IOFactory;

class ExportData extends Component
{
    public function exportCampaignData($response_header,$response_data)
    {
        // Create a new PHPExcel object
        $spreadsheet = new PHPExcel();
        $sheet = $spreadsheet->setActiveSheetIndex(0);

        // Define headers
        $dataR= [];
        // Set header cells
        $rowh = 1; $colh = 0;

        $sheet->setCellValueByColumnAndRow($colh , $rowh, 'Campaign ID');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Campaign Name');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Marketplace Name');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Marketplace Id');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Campaign Type');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Campaign Status');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Delivery Status');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Campaign Budget');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Budget currency');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Campaign Bidding Strategy');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Start Date');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'End Date');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Total Budget');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Impressions');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Clicks');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Click Through Rate (CTR)');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Targeting Settings');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Top-of-search impression share (IS)');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Spend');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Cost-per-click (CPC)');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Sales');         
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Conversion Rate');        
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Unit Ordered');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Return on Ad spend (ROAS)');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Advertising cost of sales (ACOS)');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Advertising cost of sales (ACOS %)');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'portfolio Id');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Profile Id');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Creation Date Time');
        $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, 'Last Updated Date Time');

        $rowh++;
        // Populate data rows
        if ($response_data) {
            $dataT=[];
            foreach ($response_data as $model) {
                $colh=0;
                $dataT[$colh]=$model;

                $sheet->setCellValueByColumnAndRow($colh ,$rowh, $model['campaign_id']??'Null');                
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1),$rowh, $model['campaign_name']??'Null');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1),$rowh, $model['marketplace']??'Null');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1),$rowh, $model['marketplace_id']??'Null');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1),$rowh, $model['ad_type']??'Null');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, $model['state']??'Null');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, $model['delivery_status']??'Null');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1),$rowh, $model['budget_type']??'Null');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1),$rowh, $model['budget_currency']??'Null');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, $model['bid_strategy']??'Null');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, $model['start_date']??'Null');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, $model['end_date']??'');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, '$'.number_format($model['budget_amount'])?? 0);
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, number_format($model['impressions'])?? 0);
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, number_format($model['clicks'])?? 0);
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, number_format($model['CTR'],2, '.', '').'%');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, $model['targeting_settings']?? '');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, number_format($model['top_of_search_placement'])?? '');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, number_format($model['spend']?? 0));
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, number_format($model['CPC']?? 0));
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, number_format($model['sales']?? 0));          
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1),$rowh, number_format($model['CVR'])??'');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, number_format($model['unit_ordered'])??'');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, number_format($model['ROAS'])??'0');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, number_format($model['ACoS'])??'0');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1), $rowh, '%'.number_format($model['ACoS_percentage'])??'0');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1),$rowh, $model['portfolio_id']??'Null');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1),$rowh, $model['profile_id']??'Null');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1),$rowh, $model['creation_date_time']??'Null');
                $sheet->setCellValueByColumnAndRow($colh = ($colh + 1),$rowh, $model['last_updated_date_time']??'Null');
                $rowh++;
            }
        }
        // Save the spreadsheet to a file
        $writer = PHPExcel_IOFactory::createWriter($spreadsheet, 'Excel2007');
        $fileName = 'campaignsAllData' . date('Y-m-d_His') . '.xlsx';
        $filePath = 'uploads/' . $fileName;
        $writer->save($filePath);
        // Disconnect worksheets to free memory
        $spreadsheet->disconnectWorksheets();
        unset($spreadsheet);
        // Return the file URL
        return ['file' => Url::base(true) . "/" . $filePath];
    }
}