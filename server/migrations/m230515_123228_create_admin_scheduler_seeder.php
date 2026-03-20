<?php

use yii\db\Migration;

/**
 * Class m230515_123228_create_admin_scheduler_seeder
 */
class m230515_123228_create_admin_scheduler_seeder extends Migration
{
    /**
     * {@inheritdoc}
     */
    public function safeUp()
    {
        $this->insert('admin_scheduler', array(
            'event_process_type' => 'SP_API',
            'event_type' => 'Inventory Reports',
            'event_name' => 'GET_MERCHANT_LISTINGS_ALL_DATA',
            'event_label' => 'All Listings Report',
            'previous_days' => 0,
            'previous_status' => 'PENDING',
            'update_daily_days' => 0,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["4:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'SP_API',
            'event_type' => 'Fulfillment by Amazon (FBA) reports',
            'event_name' => 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL',
            'event_label' => 'Flat File All Orders Report by Order Date',
            'previous_days' => 365,
            'previous_status' => 'PENDING',
            'update_daily_days' => 14,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["4:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_PRODUCTS',
            'event_name' => 'spCampaigns',
            'event_label' => 'Sponsored Products Campaigns Report',
            'previous_days' => 60,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_PRODUCTS',
            'event_name' => 'spAdvertisedProduct',
            'event_label' => 'Sponsored Products Advertised Product Report',
            'previous_days' => 60,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_PRODUCTS',
            'event_name' => 'adGroups',
            'event_label' => 'Sponsored Products AdGroup Report',
            'previous_days' => 60,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_PRODUCTS',
            'event_name' => 'keywords',
            'event_label' => 'Sponsored Products Keywords Report',
            'previous_days' => 60,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_PRODUCTS',
            'event_name' => 'spSearchTerm',
            'event_label' => 'Sponsored Products Search Term Report',
            'previous_days' => 60,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_PRODUCTS',
            'event_name' => 'spTargeting',
            'event_label' => 'Sponsored Products Targeting Report',
            'previous_days' => 60,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_PRODUCTS',
            'event_name' => 'campaignPlacement',
            'event_label' => 'Sponsored Products Campaign Placement Report',
            'previous_days' => 60,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_PRODUCTS',
            'event_name' => 'spPurchasedProduct',
            'event_label' => 'Sponsored Products Purchased Product Report',
            'previous_days' => 60,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_BRANDS',
            'event_name' => 'sbCampaigns',
            'event_label' => 'Sponsored Brands Campaigns Report',
            'previous_days' => 60,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_BRANDS',
            'event_name' => 'sbAdGroup',
            'event_label' => 'Sponsored Brands AdGroups Report',
            'previous_days' => 60,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_BRANDS',
            'event_name' => 'sbCampaignPlacement',
            'event_label' => 'Sponsored Brands Campaign Placement Report',
            'previous_days' => 60,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_BRANDS',
            'event_name' => 'sbPurchasedProduct',
            'event_label' => 'Sponsored Brands Purchased Product Report',
            'previous_days' => 60,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_BRANDS',
            'event_name' => 'keywords',
            'event_label' => 'Sponsored Brands Keywords Report',
            'previous_days' => 60,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_BRANDS',
            'event_name' => 'sbTargeting',
            'event_label' => 'Sponsored Brands Targeting Report',
            'previous_days' => 60,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        /*$this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'sponsoredBrandsVideo',
            'event_name' => 'campaigns',
            'event_label' => 'Sponsored Brands Video Campaigns Report',
            'previous_days' => 60,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));*/

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_DISPLAY',
            'event_name' => 'sdCampaigns',
            'event_label' => 'Sponsored Display Campaigns Report',
            'previous_days' => 60,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_DISPLAY',
            'event_name' => 'sdAdGroup',
            'event_label' => 'Sponsored Display adGroups Report',
            'previous_days' => 60,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_DISPLAY',
            'event_name' => 'sdAdvertisedProduct',
            'event_label' => 'Sponsored Display Product Ads Report',
            'previous_days' => 65,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_DISPLAY',
            'event_name' => 'sdPurchasedProduct',
            'event_label' => 'Sponsored Display Asins Report',
            'previous_days' => 60,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_DISPLAY',
            'event_name' => 'sdTargeting',
            'event_label' => 'Sponsored Display Targets Report',
            'previous_days' => 60,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));

        /*$this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'sponsoredDisplay',
            'event_name' => 'productAds',
            'event_label' => 'Sponsored Display productAds Report',
            'previous_days' => 60,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 1,
            'created_at' => time(),
            'updated_at' => time()
        ));*/

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_TELEVISION',
            'event_name' => 'stCampaigns',
            'event_label' => 'Sponsored Television Campaigns Report',
            'previous_days' => 95,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 0,
            'created_at' => time(),
            'updated_at' => time()
        ));

        $this->insert('admin_scheduler', array(
            'event_process_type' => 'ADVERTISING_API',
            'event_type' => 'SPONSORED_TELEVISION',
            'event_name' => 'stTargeting',
            'event_label' => 'Sponsored Television Targeting Report',
            'previous_days' => 65,
            'previous_status' => 'PENDING',
            'update_daily_days' => 7,
            'update_daily_status' => 'PENDING',
            'daily_frequency' => 1,
            'frequency_status' => 'PENDING',
            'daily_frequency_slots' => '["5:30"]',
            'sync_process' => 'add',
            'is_dependent' => 0,
            'marketplace' => '',
            'marketplace_id' => '',
            'status' => 0,
            'created_at' => time(),
            'updated_at' => time()
        ));

    }

    /**
     * {@inheritdoc}
     */
    public function safeDown()
    {
        echo "m230515_123228_create_admin_scheduler_seeder cannot be reverted.\n";

        return false;
    }

    /*
    // Use up()/down() to run migration code without a transaction.
    public function up()
    {

    }

    public function down()
    {
        echo "m230515_123228_create_admin_scheduler_seeder cannot be reverted.\n";

        return false;
    }
    */
}
