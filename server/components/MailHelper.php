<?php

namespace app\components;

use app\models\EmailTemplate;
use Postmark\PostmarkClient;
use yii\base\Component;
use Yii;
use yii\helpers\Json;

class MailHelper extends Component
{
    public $logHelperObj;

    public function __construct($config = [])
    {
        $this->logHelperObj = (new LogHelper());
        parent::__construct($config);
    }

    public function sendMail($user, $toMail = null, $formEmail = null, $subject = null, $emailBody = null, $attachments = null)
    {
        try {
            $message = Yii::$app->mailer->compose();
            $message->setTo($toMail)
                ->setCc(CC_EMAIL)
                ->setFrom([$formEmail])
                ->setSubject($subject)
                ->setHtmlBody(Yii::$app->mailer->render('layouts/mail_view', [
                    'title' => $subject,
                    'user_name' => isset($emailBody['user_name']) ? $emailBody['user_name'] : '',
                    'invitation_url' => isset($emailBody['invitation_url']) ? $emailBody['invitation_url'] : '',
                    'log_img' => $message->embed(\Yii::getAlias('@app/mail/img/esf_logo.png')),
                ], Yii::$app->mailer->htmlLayout));
            if ($attachments) {
                foreach ($attachments as $file) {
                    $message->attach($file['file_path'], ['fileName' => $file['file_name']]);
                }
            }
            $message->send();
        } catch (\Exception $e) {
            $this->logHelperObj->userSystemLog($user, 'Send Mail', 'Send Mail', $e->getCode(), $e);
        }
    }

    public function sendMail2($user, $toMail = null, $formEmail = null, $subject = null, $emailBody = null, $attachments = null)
    {
        try {
            $message = Yii::$app->mailer->compose();
            $message->setTo($toMail)
                ->setFrom([$formEmail])
                ->setSubject($subject)
                ->setHtmlBody(Yii::$app->mailer->render('layouts/mail_view2', [
                    'title' => $subject,
                    'email_body' => $emailBody,
                    'log_img' => $message->embed(\Yii::getAlias('@app/mail/img/esf_logo.png')),
                ], Yii::$app->mailer->htmlLayout));
            if ($attachments) {
                foreach ($attachments as $file) {
                    $message->attach($file['file_path'], ['fileName' => $file['file_name']]);
                }
            }
            $message->send();
        } catch (\Exception $e) {
            $this->logHelperObj->userSystemLog($user, 'Send Mail', 'Send Mail', $e->getCode(), $e);
        }
    }

}