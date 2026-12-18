/**
 * Tests for the lifecycle email template renderer, run against the real files
 * in backend/email-templates/.
 *
 * WHAT MUST NEVER REACH AN INBOX
 *  - an unfilled {{merge_tag}} (spec QA: "no {{ left in a sent test");
 *  - the build notes in the HTML comments, which are written for us;
 *  - a half-filled email — any empty field the template uses holds the whole
 *    send instead (spec global rule 5).
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ESF_LOGO_IMG, loadTemplate, placeholdersIn, renderTemplate } from '../../services/email-template.service.js';
import { LIFECYCLE_FLOWS } from '../../config/lifecycle-flows.js';

const TEMPLATES_DIR = fileURLToPath(new URL('../../../email-templates/', import.meta.url));

function allTemplates(dir = TEMPLATES_DIR): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return allTemplates(full);
    return name.endsWith('.html') ? [relative(TEMPLATES_DIR, full).replace(/\\/g, '/')] : [];
  });
}

const FLOW1_FIELDS = {
  first_name: 'Asha',
  connect_url: 'https://api.bidbison.com/api/v1/email-track/click?token=abc.def',
  video_url: 'https://video.example.com/setup',
  company_address: '1 Example Street, Springfield',
  unsubscribe_url: 'https://api.bidbison.com/api/v1/unsubscribe?token=u1',
  example_wasted_spend: '$2,340',
  example_zero_sale_keywords: '47',
  example_high_acos_campaigns: '9',
  example_missed_terms: '12',
};

describe('the template files', () => {
  it('are all present: 39 files across the five flows', () => {
    expect(allTemplates()).toHaveLength(39);
  });

  it('every one but the rotating slots carries a subject line and a preheader', () => {
    for (const file of allTemplates().filter((f) => !f.includes('rotating-slots/'))) {
      const t = loadTemplate(file);
      expect(t.subject, file).not.toBe('');
      expect(t.preheader, file).not.toBe('');
    }
  });

  it('every marketing email in an enabled flow carries the postal address and an unsubscribe link', () => {
    // Spec section 10: company_address is "required in every marketing email".
    for (const flow of Object.values(LIFECYCLE_FLOWS)) {
      for (const email of flow.emails.filter((e) => e.category === 'marketing')) {
        const used = placeholdersIn(loadTemplate(email.file).html.replace(/<!--[\s\S]*?-->/g, ''));
        expect(used, email.file).toEqual(expect.arrayContaining(['company_address', 'unsubscribe_url']));
      }
    }
  });

  it('every email the flow catalogue references exists and loads', () => {
    for (const flow of Object.values(LIFECYCLE_FLOWS)) {
      for (const email of flow.emails) expect(() => loadTemplate(email.file), email.file).not.toThrow();
    }
  });
});

describe('renderTemplate', () => {
  it('reads the subject from the comment and fills every merge field', () => {
    const r = renderTemplate(loadTemplate('flow-1/01-welcome-connect.html'), FLOW1_FIELDS);
    if (!r.ok) throw new Error(`missing ${r.missing.join(', ')}`);

    expect(r.subject).toBe('Welcome to eStore Factory, one step left');
    expect(r.html).toContain('Welcome, Asha. One step left.');
    expect(r.html).toContain('href="https://video.example.com/setup"');
    expect(r.html).not.toMatch(/\{\{/);
  });

  it('strips every build-note comment', () => {
    for (const email of LIFECYCLE_FLOWS[1]!.emails) {
      const r = renderTemplate(loadTemplate(email.file), FLOW1_FIELDS);
      if (!r.ok) throw new Error(`${email.file}: missing ${r.missing.join(', ')}`);
      expect(r.html, email.file).not.toContain('<!--');
      expect(r.html, email.file).not.toMatch(/\{\{/);
    }
  });

  it('holds the email, naming every missing field, when any used field is empty', () => {
    const r = renderTemplate(loadTemplate('flow-1/01-welcome-connect.html'), {
      ...FLOW1_FIELDS, video_url: null, company_address: '  ',
    });
    expect(r).toEqual({ ok: false, missing: expect.arrayContaining(['video_url', 'company_address']) });
  });

  it('does not require a field that only appears inside a build-note comment', () => {
    // flow-2/07 mentions {{expiry_date}} only in a comment about an optional variant.
    const t = loadTemplate('flow-2/07-final-recap.html');
    expect(placeholdersIn(t.html)).toContain('expiry_date');
    const r = renderTemplate(t, {
      first_name: 'A', activate_url: 'https://x', company_address: 'A', unsubscribe_url: 'https://u',
      wasted_spend: '$10', zero_sale_keywords: 3, high_acos_campaigns: 2, missed_terms: 1, est_loss: '$5',
    });
    expect(r.ok).toBe(true);
  });

  it('fills the subject too, unescaped, and the body HTML-escaped', () => {
    const r = renderTemplate(
      { file: 't', subject: '{{worst_keyword}} spent {{spend}}', preheader: '', html: '<p>{{worst_keyword}}</p>' },
      { worst_keyword: 'kids & "toys"', spend: '$40' },
    );
    expect(r).toEqual({ ok: true, subject: 'kids & "toys" spent $40', html: '<p>kids &amp; &quot;toys&quot;</p>' });
  });

  it('shows the eStore Factory logo (inline image) in the header, never the old wordmark', () => {
    const r = renderTemplate(loadTemplate('flow-1/01-welcome-connect.html'), FLOW1_FIELDS);
    if (!r.ok) throw new Error('render failed');
    expect(r.html).toContain(ESF_LOGO_IMG);
    expect(r.html).toContain('src="cid:esf-logo@estorefactory"');
    expect(r.html).not.toContain('Bison</span>');
  });

  it('swaps an old Bid Bison wordmark (and its byline) for the eStore Factory logo', () => {
    const old = '<td><!-- Swap this text wordmark for your logo image (max height 32px) -->\n'
      + '<span style="color:#fff;">Bid<span style="color:#E8A33D;">Bison</span></span><div style="x">by eStore Factory</div></td>';
    const r = renderTemplate({ file: 't', subject: 's', preheader: '', html: old }, {});
    expect(r).toEqual({ ok: true, subject: 's', html: `<td>${ESF_LOGO_IMG}</td>` });
  });

  it('every template with a header carries exactly one eStore Factory logo', () => {
    for (const file of allTemplates()) {
      const html = readFileSync(join(TEMPLATES_DIR, file), 'utf8');
      if (file.includes('rotating-slots')) continue;
      expect(html.match(/cid:esf-logo@estorefactory/g)?.length, file).toBe(1);
      expect(html, file).not.toContain('Swap this text wordmark');
    }
  });

  it('tags outside links with UTM, but leaves our own API links and mailto alone', () => {
    const r = renderTemplate(loadTemplate('flow-1/02-stuck-on-connection.html'), FLOW1_FIELDS, {
      utm: { utm_source: 'email', utm_medium: 'lifecycle', utm_campaign: 'flow1_email02' },
      skipUtmFor: ['https://api.bidbison.com'],
    });
    if (!r.ok) throw new Error('render failed');

    expect(r.html).toContain(
      'href="https://calendly.com/bidbison-support/30min?utm_source=email&amp;utm_medium=lifecycle&amp;utm_campaign=flow1_email02"',
    );
    expect(r.html).toContain('href="https://api.bidbison.com/api/v1/email-track/click?token=abc.def"');
    expect(r.html).toContain('href="https://api.bidbison.com/api/v1/unsubscribe?token=u1"');
    expect(r.html).toContain('href="mailto:support@estorefactory.com"');
  });
});
