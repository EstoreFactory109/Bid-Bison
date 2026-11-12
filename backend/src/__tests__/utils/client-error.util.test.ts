import { describe, expect, it } from 'vitest';
import { clientErrorMessage, isInternalErrorMessage } from '../../utils/client-error.util.js';

describe('clientErrorMessage', () => {
  it('passes messages written for people through unchanged', () => {
    expect(clientErrorMessage(new Error('Campaign not found'), 'x')).toBe('Campaign not found');
    expect(clientErrorMessage(new Error('marketplace_id is required'), 'x')).toBe('marketplace_id is required');
    expect(clientErrorMessage(new Error('Amazon Ads API 400: {"code":"INVALID_ARGUMENT","details":"Bid too low"}'), 'x'))
      .toBe('Amazon Ads API 400: {"code":"INVALID_ARGUMENT","details":"Bid too low"}');
  });

  it('hides SQL, driver and runtime errors behind the fallback', () => {
    const fb = 'Something went wrong on get campaigns';
    expect(clientErrorMessage(new Error('Failed query: select `id` from `users` where `users`.`id` = ? params: 192'), fb)).toBe(fb);
    expect(clientErrorMessage(new Error("ER_BAD_FIELD_ERROR: Unknown column 'x' in 'field list'"), fb)).toBe(fb);
    expect(clientErrorMessage(new Error('connect ECONNREFUSED 10.0.0.1:3306'), fb)).toBe(fb);
    expect(clientErrorMessage(new Error("Cannot read properties of undefined (reading 'id')"), fb)).toBe(fb);
    expect(clientErrorMessage(new Error('x.map is not a function'), fb)).toBe(fb);
  });

  it('uses the fallback for non-errors, and a generic line when none is given', () => {
    expect(clientErrorMessage(undefined, 'fb')).toBe('fb');
    expect(clientErrorMessage(new Error(''), 'fb')).toBe('fb');
    expect(clientErrorMessage('plain refusal')).toBe('plain refusal');
    expect(clientErrorMessage(new Error('Failed query: select 1'))).toBe('Something went wrong. Please try again.');
  });

  it('does not flag ordinary words', () => {
    expect(isInternalErrorMessage('Select at least one campaign')).toBe(false);
    expect(isInternalErrorMessage('Update the budget and try again')).toBe(false);
  });
});
