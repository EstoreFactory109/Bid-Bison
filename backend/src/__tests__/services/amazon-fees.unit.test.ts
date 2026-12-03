/** One Product Fees API answer as a unit fee (shape as Amazon answered on account 192, Dec 2026). */
import { describe, it, expect } from 'vitest';
import { unitFeeOf } from '../../services/amazon-fees.service.js';

describe('unitFeeOf', () => {
  it('splits referral, FBA and the rest', () => {
    expect(unitFeeOf({
      Status: 'Success',
      FeesEstimate: {
        TotalFeesEstimate: { Amount: 206.67 },
        FeeDetailList: [
          { FeeType: 'ReferralFee', FinalFee: { Amount: 148.2 } }, { FeeType: 'PerItemFee', FinalFee: { Amount: 0 } },
          { FeeType: 'VariableClosingFee', FinalFee: { Amount: 0 } }, { FeeType: 'FBAFees', FinalFee: { Amount: 58.47 } },
        ],
      },
    })).toEqual({ total: 206.67, referral: 148.2, fba: 58.47, other: 0 });
  });

  it('no estimate when Amazon did not answer with Success', () => {
    expect(unitFeeOf({ Status: 'ClientError' })).toBeNull();
    expect(unitFeeOf({ Status: 'Success', FeesEstimate: {} })).toBeNull();
  });
});
