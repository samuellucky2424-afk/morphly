/* global AdminAPI, escapeHtml */
(() => {
  'use strict';
  const root = document.querySelector('#emailCampaignsRoot');
  const endpoint = '/api/admin-email-campaigns';
  const sections = { campaigns: 'All Campaigns', segments: 'Recipient Segments', templates: 'Email Templates', analytics: 'Analytics', settings: 'Settings' };
  const statuses = { draft: 'Draft', scheduled: 'Scheduled', sending: 'Sending', completed: 'Completed', partially_failed: 'Partially Failed', failed: 'Failed', cancelled: 'Cancelled' };
  const variables = ['first_name', 'username', 'remaining_credits', 'telegram_link', 'dashboard_url', 'unsubscribe_url'];
  const defaultAudience = () => ({ segment: 'all', user_ids: [], from: '', to: '' });
  const draftFields = () => ({ name: '', subject: '', preview_text: '', sender_name: 'Morphly', reply_to: '', content: '', community_cta: false,
    community_text: 'Join the Morphly Community', community_url: '' });
  const ui = { section: 'campaigns', screen: 'section', segments: {}, step: 1, rows: [], templates: [], picks: [], busy: false, narrow: false };
  const get = (view, params = {}) => AdminAPI.request(`${endpoint}?${new URLSearchParams({ view, ...params })}`);
  const post = (action, body = {}) => AdminAPI.request(endpoint, { method: 'POST', body: JSON.stringify({ ...body, action }) });
  const safe = (text) => escapeHtml(text ?? '');
  const fmt = value => value == null ? 'Unavailable' : Number(value).toLocaleString('en-NG');
  const pct = value => value == null ? 'Unavailable' : `${value.toFixed(1)}%`;
  const when = value => value ? new Date(value).toLocaleString('en-NG') : '—';
  const human = text => String(text || 'queued').replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
  const button = (text, action, { id = '', kind = 'secondary', disabled = false } = {}) => `<button type="button" class="${kind}-button" data-campaign-action="${action}" ${id ? `data-id="${safe(id)}"` : ''} ${disabled ? 'disabled' : ''}>${safe(text)}</button>`;
  const field = (name, label, value, attributes = '') => `<label class="form-field"><span>${label}</span><input name="${name}" value="${safe(value)}" ${attributes}></label>`;
  const option = (key, name, selected) => `<option value="${safe(key)}" ${key === selected ? 'selected' : ''}>${safe(name)}</option>`;
  const statusBadge = status => `<span class="campaign-status campaign-${safe(status)}">${safe(statuses[status] || human(status))}</span>`;
  const metrics = values => `<div class="campaign-metrics">${values.map(([label, value]) => `<article class="panel"><span>${safe(label)}</span><strong>${safe(value)}</strong></article>`).join('')}</div>`;
  const statusSummary = () => ui.overview ? metrics([
    ['Eligible email recipients', ui.eligible == null ? '—' : fmt(ui.eligible)], ['Campaigns sent', fmt(ui.overview.campaigns_sent)],
    ['Emails delivered', fmt(ui.overview.delivered)], ['Average campaign click rate', pct(ui.overview.average_click_rate)],
    ['Failed or bounced', fmt(ui.overview.unsuccessful)],
  ]) : '';
  const table = (label, columns, rows, empty) => `<div class="campaign-table"><table aria-label="${label}"><thead><tr>${columns.map(title => `<th scope="col">${title}</th>`).join('')}</tr></thead><tbody>${rows || `<tr><td colspan="${columns.length}">${empty}</td></tr>`}</tbody></table></div>`;

  function notify(message, error = false) {
    const alert = root.querySelector(error ? '[role="alert"]' : '[role="status"]');
    if (alert) { alert.textContent = message; alert.hidden = !message; }
  }

  function shell(content, navigation = true) {
    root.innerHTML = `${navigation ? `<div class="campaign-toolbar"><nav class="campaign-tabs" aria-label="Campaign management">${Object.entries(sections).map(([key, label]) => `<button type="button" data-campaign-action="section" data-id="${key}" ${key === ui.section ? 'aria-current="page"' : ''}>${label}</button>`).join('')}</nav>${button('New Campaign', 'new', { kind: 'primary' })}</div>` : ''}<p role="alert" class="campaign-error" hidden></p><p role="status" class="campaign-notice" hidden></p>${content}`;
  }

  function renderCampaigns() {
    const rows = ui.rows.map(row => {
      const counts = row.counts || {};
      const actions = [button('View', 'view', { id: row.id }), button('Duplicate', 'duplicate', { id: row.id })];
      if (row.status === 'draft') actions.push(button('Edit draft', 'edit', { id: row.id }), button('Delete draft', 'delete', { id: row.id }));
      else actions.push(button('Analytics', 'detail-analytics', { id: row.id }));
      if (row.status === 'scheduled') actions.push(button('Cancel scheduled send', 'cancel', { id: row.id }));
      return `<tr><td><strong>${safe(row.name)}</strong></td><td>${safe(row.subject || '—')}</td><td>${safe(ui.segments[row.audience?.segment]?.[0] || row.audience?.segment || '—')}</td><td>${fmt(row.recipient_count)}</td><td>${fmt(counts.delivered || 0)}</td><td>${fmt(counts.unsuccessful || 0)}</td><td>${pct(row.click_tracking && counts.delivered ? 100 * (counts.clicked_delivered || 0) / counts.delivered : null)}</td><td>${safe(when(row.created_at))}</td><td>${safe(when(row.started_at || row.scheduled_at))}</td><td>${statusBadge(row.status)}</td><td><details class="campaign-actions"><summary>Actions</summary>${actions.join('')}</details></td></tr>`;
    }).join('');
    shell(`${statusSummary()}<section class="panel campaign-panel"><div class="campaign-toolbar"><h2>Campaign history</h2><div class="campaign-inline"><label>Status <select name="history_status">${option('', 'All statuses', ui.filter || '')}${Object.entries(statuses).map(([key, name]) => option(key, name, ui.filter)).join('')}</select></label>${button('Refresh', 'refresh')}</div></div>${table('Campaign history', ['Campaign', 'Subject', 'Audience', 'Recipients', 'Delivered', 'Failed', 'Click rate', 'Created', 'Scheduled or sent', 'Status', 'Actions'], rows, 'No campaigns match this view.')}${ui.next ? button('Load more campaigns', 'more') : ''}</section>`);
  }

  async function loadCampaigns(more = false) {
    const result = await get('', { ...(more ? { cursor: ui.next } : {}), ...(ui.filter ? { status: ui.filter } : {}) });
    ui.rows = more ? ui.rows.concat(result.campaigns) : result.campaigns;
    ui.next = result.next;
    ui.segments = result.segments;
    if (result.overview) ui.overview = result.overview;
    if (!more) {
      try { ui.eligible = (await post('audience', { audience: defaultAudience() })).eligible; }
      catch { ui.eligible = null; }
    }
    renderCampaigns();
  }

  function segmentInputs(audience, manual = false) {
    const description = ui.segments[audience.segment]?.[1] || '';
    return `<div class="campaign-fields"><label class="form-field"><span>Recipient segment</span><select name="segment">${Object.entries(ui.segments).map(([key, value]) => option(key, value[0], audience.segment)).join('')}</select></label>${field('from', 'Registered from (UTC)', audience.from, 'type="date"')}${field('to', 'Registered through (UTC)', audience.to, 'type="date"')}</div><p class="campaign-help">${safe(description)}</p>${manual ? `<label class="form-field"><span>Find verified accounts by name, email or ID</span><div class="campaign-inline"><input name="search" type="search" minlength="3" maxlength="100">${button('Find users', 'search')}</div></label><div id="campaignSearchResults"></div><ul class="campaign-selected">${audience.user_ids.map(id => `<li>${safe(ui.picks.find(user => user.id === id)?.email || id)} ${button('Remove', 'unpick', { id })}</li>`).join('')}</ul>` : ''}`;
  }

  function renderSegments() {
    ui.segmentAudience ||= defaultAudience();
    shell(`<section class="panel campaign-panel"><h2>Estimate an audience</h2>${segmentInputs(ui.segmentAudience, ui.segmentAudience.segment === 'manual')}<div class="campaign-inline">${button('Calculate recipients', 'count-segment')} <span id="campaignCount"></span></div></section><section class="panel campaign-panel"><h2>Segment definitions</h2><dl class="campaign-definitions">${Object.values(ui.segments).map(([label, description]) => `<div><dt>${safe(label)}</dt><dd>${safe(description)}</dd></div>`).join('')}</dl></section>`);
  }

  function renderTemplates() {
    shell(`<section class="panel campaign-panel"><div class="campaign-toolbar"><h2>Reusable templates</h2>${button('Create template', 'new-template')}</div><div class="campaign-templates">${ui.templates.length ? ui.templates.map(template => `<article><h3>${safe(template.name)}</h3><p>${safe(template.subject)}</p><div class="campaign-inline">${button('Use template', 'use-template', { id: template.id, kind: 'primary' })}${button('Edit', 'edit-template', { id: template.id })}${button('Duplicate', 'duplicate-template', { id: template.id })}${!template.built_in ? button('Delete', 'delete-template', { id: template.id }) : ''}</div></article>`).join('') : '<p>No email templates yet.</p>'}</div></section>`);
  }

  const trackingDescription = '<p class="campaign-help">Open rates are approximate and depend on mailbox privacy settings. Telegram clicks count people who clicked the invitation, independent of whether they joined.</p>';

  async function loadSection(section) {
    ui.section = section;
    ui.screen = 'section';
    if (location.search) history.replaceState(null, '', location.pathname);
    shell('<p class="campaign-help">Loading…</p>');
    if (section === 'campaigns') return loadCampaigns();
    if (section === 'segments') { if (!Object.keys(ui.segments).length) ui.segments = (await get('')).segments; return renderSegments(); }
    if (section === 'templates') { ui.templates = (await get('templates')).templates; return renderTemplates(); }
    if (section === 'analytics') {
      const { overview, tracking } = await get('analytics');
      return shell(`<section class="campaign-panel panel"><h2>Campaign performance</h2>${metrics([
        ['Provider accepted', fmt(overview.accepted)], ['Delivered', fmt(overview.delivered)], ['Bounced', fmt(overview.bounced)],
        ['Failed', fmt(overview.failed)], ['Spam complaints', fmt(overview.complained)], ['Unsubscribed', fmt(overview.unsubscribed)],
        ['Unique recipients who clicked', tracking.click || overview.clicked ? fmt(overview.clicked) : 'Unavailable'],
        ['Average click rate', pct(overview.average_click_rate)], ['Telegram invitation clicks', tracking.click || overview.telegram ? fmt(overview.telegram) : 'Unavailable'],
        ['Open rate', pct(overview.open_rate)],
      ])}${trackingDescription}</section>`);
    }
    const settings = await get('settings');
    shell(`<section class="panel campaign-panel"><h2>Community settings</h2>${field('telegram_url', 'Official Telegram invitation URL', settings.telegram_url, 'type="url" maxlength="2048" placeholder="https://t.me/…"')}${button('Save settings', 'save-settings', { kind: 'primary' })}</section><section class="panel campaign-panel"><h2>Email configuration</h2><dl class="campaign-definitions"><div><dt>Verified sender</dt><dd>${safe(settings.sender_address || 'Unavailable')}</dd></div><div><dt>Dispatch</dt><dd>${safe(settings.configured ? human(settings.mode) : 'Setup required')}</dd></div><div><dt>Marketing attempt limits</dt><dd>${fmt(settings.daily_limit)} per UTC day · ${fmt(settings.monthly_limit)} per UTC month</dd></div><div><dt>Click / open tracking</dt><dd>${settings.click_tracking ? 'Enabled' : 'Unavailable'} / ${settings.open_tracking ? 'Enabled' : 'Unavailable'}</dd></div></dl><p class="campaign-help">Transactional email uses the existing Morphly email flow. Scheduled campaigns start on the first worker run at or after the chosen time.</p><div>${button('Sync existing Resend suppressions', 'sync-suppressions')}</div></section>`);
  }

  function composer() {
    const edit = ui.draft;
    return `<div class="campaign-compose"><div class="campaign-editor-tools" role="group" aria-label="Email formatting">
      <select name="block_format" aria-label="Paragraph style">${option('', 'Paragraph style', '')}${option('p', 'Paragraph')}${option('h1', 'Heading 1')}${option('h2', 'Heading 2')}${option('h3', 'Heading 3')}</select>
      ${[['bold','Bold'],['italic','Italic'],['insertUnorderedList','Bullet list'],['insertOrderedList','Numbered list'],['undo','Undo'],['redo','Redo']].map(([cmd, label]) => `<button type="button" class="secondary-button" data-editor-command="${cmd}">${label}</button>`).join('')}
      ${button('Link', 'tool-link')}${button('Image', 'tool-image')}${button('CTA button', 'tool-cta')}
      <select name="variable" aria-label="Insert personalization variable">${option('', 'Insert variable', '')}${variables.map(value => option(value, `{{${value}}}`)).join('')}</select></div>
      <div id="campaignEditor" role="textbox" aria-label="Email content" aria-multiline="true" contenteditable="true" class="campaign-editor"></div></div>
      <label class="campaign-check"><input name="community_cta" type="checkbox" ${edit.community_cta ? 'checked' : ''}> Include the Telegram community CTA</label>
      <div class="campaign-fields">${field('community_text', 'Community button text', edit.community_text, 'maxlength="65"')}${field('community_url', 'Campaign Telegram URL', edit.community_url, 'type="url" maxlength="2048" placeholder="Use the official URL in settings"')}</div>
      <dialog id="campaignLinkDialog"><form method="dialog" id="campaignLinkForm"><h3 id="campaignLinkTitle">Insert link</h3>${field('url', 'HTTPS URL', '', 'required maxlength="2048"')}${field('label', 'Label or alternative text', '', 'required maxlength="160"')}<div class="campaign-inline">${button('Cancel', 'tool-close')}<button type="submit" class="primary-button">Insert</button></div><p class="campaign-error" id="campaignLinkError" role="alert" hidden></p></form></dialog>`;
  }

  function previewBox() {
    return `<div class="campaign-preview"><div class="campaign-toolbar"><h3>Email preview</h3><div class="campaign-inline">${button('Desktop', 'wide')}${button('Mobile', 'narrow')}</div></div><p class="campaign-help">Preview uses sample personalization.</p><div class="campaign-frame-wrap ${ui.narrow ? 'campaign-mobile' : ''}"><iframe title="Campaign email preview" sandbox="" referrerpolicy="no-referrer"></iframe></div></div>`;
  }

  function setPreview(preview) {
    const frame = root.querySelector('.campaign-preview iframe');
    if (frame) frame.srcdoc = preview?.html || '<p style="font:16px system-ui;padding:18px">Select Preview email to render this draft.</p>';
  }

  function detailsFields(draft) {
    return `<div class="campaign-fields">${field('name', 'Internal name', draft.name, 'required maxlength="100"')}${field('subject', 'Email subject', draft.subject, 'maxlength="160"')}${field('preview_text', 'Preview text', draft.preview_text, 'maxlength="160"')}${field('sender_name', 'Sender display name', draft.sender_name, 'maxlength="65"')}${field('reply_to', 'Reply-to address', draft.reply_to, 'type="email" maxlength="254"')}</div>`;
  }

  function renderWizard() {
    const draft = ui.draft;
    const template = ui.screen === 'template';
    const headings = ['Campaign details', 'Select recipients', 'Email composer', 'Review and send'];
    let content = '';
    if (template || ui.step === 1) content += detailsFields(draft);
    if (!template && ui.step === 2) content = `${segmentInputs(draft.audience, draft.audience.segment === 'manual')}<div class="campaign-inline">${button('Calculate recipients', 'count-draft')}<span id="campaignCount" role="status"></span></div>`;
    if (template || ui.step === 3) content += `${composer()}<div class="campaign-inline">${button('Preview email', 'preview')}<label class="form-field"><span>Test address</span><input name="test_email" type="email" autocomplete="off" placeholder="qa@example.com" value="${safe(ui.testEmail || '')}"></label>${button('Send Test Email', 'test')}</div>${previewBox()}`;
    if (!template && ui.step === 4) {
      const preview = ui.preview;
      const audience = ui.review;
      content = `<dl class="campaign-definitions"><div><dt>Campaign</dt><dd>${safe(draft.name)}</dd></div><div><dt>Subject</dt><dd>${safe(preview?.subject || draft.subject)}</dd></div><div><dt>Audience</dt><dd>${safe(ui.segments[draft.audience.segment]?.[0])}</dd></div><div><dt>Eligible recipients</dt><dd>${fmt(audience?.eligible)}</dd></div><div><dt>Excluded recipients</dt><dd>${fmt(audience?.excluded)}</dd></div><div><dt>Sender</dt><dd>${safe(preview?.sender)}</dd></div></dl>
        <p class="campaign-help">Send Now queues a background batch. Scheduled sends start on the next worker run after the chosen local time. The remaining volume and retries follow the worker cadence and sending limits.</p>
        ${preview?.missing_telegram ? '<p class="campaign-error">Set an official Telegram URL or turn off the community CTA.</p>' : ''}${!preview?.can_send ? '<p class="campaign-help">Bulk delivery is disabled in this environment.</p>' : ''}
        ${previewBox()}<div class="campaign-fields">${field('scheduled_at', 'Schedule in your local time', ui.schedule || '', 'type="datetime-local"')}</div>
        <label class="campaign-check"><input type="checkbox" name="confirmed"> I confirm the reviewed content and eligible audience for this bulk email.</label>`;
    }
    const unavailable = !ui.review?.eligible || ui.review.eligible > ui.review.limit || ui.preview?.missing_telegram || !ui.preview?.can_send;
    shell(`<div class="campaign-inline">${button(template ? 'Back to templates' : 'Back to campaigns', 'back-list')}</div><section class="panel campaign-panel"><h2>${template ? 'Email template' : headings[ui.step - 1]}</h2>${!template ? `<ol class="campaign-steps">${headings.map((label,index) => `<li ${ui.step === index + 1 ? 'aria-current="step"' : ''}>${label}</li>`).join('')}</ol>` : ''}${content}<div class="campaign-wizard-actions">${button(template ? 'Save template' : 'Save as Draft', 'save', { kind: template ? 'primary' : 'secondary' })}${!template && ui.step > 1 ? button('Back', 'previous-step') : ''}${!template && ui.step < 4 ? button('Continue', 'next-step', { kind: 'primary' }) : ''}${!template && ui.step === 4 ? button('Schedule Campaign', 'schedule', { disabled: unavailable }) + button('Send Now', 'send', { kind: 'primary', disabled: unavailable }) : ''}</div></section>`, false);
    const editor = root.querySelector('#campaignEditor');
    if (editor) editor.innerHTML = draft.content;
    setPreview(ui.preview);
  }

  function copyFromForm() {
    if (!['wizard', 'template'].includes(ui.screen)) return;
    for (const key of ['name', 'subject', 'preview_text', 'sender_name', 'reply_to', 'community_text', 'community_url']) {
      const input = root.querySelector(`[name="${key}"]`);
      if (input) ui.draft[key] = input.value;
    }
    const cta = root.querySelector('[name="community_cta"]');
    if (cta) ui.draft.community_cta = cta.checked;
    const editor = root.querySelector('#campaignEditor');
    if (editor) ui.draft.content = editor.innerHTML;
    const test = root.querySelector('[name="test_email"]');
    if (test) ui.testEmail = test.value;
    const schedule = root.querySelector('[name="scheduled_at"]');
    if (schedule) ui.schedule = schedule.value;
    copyAudience();
  }

  function copyAudience() {
    const audience = ui.screen === 'wizard' ? ui.draft.audience : ui.section === 'segments' && ui.screen === 'section' ? ui.segmentAudience : null;
    if (!audience) return;
    for (const key of ['segment','from','to']) {
      const input = root.querySelector(`[name="${key}"]`);
      if (input) audience[key] = input.value;
    }
  }

  function newWizard(campaign = {}, template = false) {
    ui.screen = template ? 'template' : 'wizard';
    ui.step = 1;
    ui.preview = ui.review = ui.pendingLaunch = ui.testOperation = null;
    ui.schedule = ui.testEmail = '';
    ui.operation = crypto.randomUUID();
    ui.selection = null;
    ui.draft = { ...draftFields(), ...campaign, audience: { ...defaultAudience(), ...campaign.audience, user_ids: [...(campaign.audience?.user_ids || [])] } };
    renderWizard();
  }

  async function loadDetail(id, cursor = '', analytics = false, preserve = false) {
    const { campaign, recipients, next, audience_label } = await get('detail', { id, ...(cursor ? { cursor } : {}) });
    ui.screen = 'detail';
    if (!preserve) ui.detail = { id, analytics, recipients: [], next: null };
    const displayed = cursor ? [...ui.detail.recipients, ...recipients] : recipients;
    ui.detail = { ...ui.detail, campaign, id, analytics, recipients: displayed, next };
    history.replaceState(null, '', `${location.pathname}?${new URLSearchParams({ campaign: id, ...(analytics ? { analytics: '1' } : {}) })}`);
    const c = campaign.counts || {};
    const rows = displayed.map(row => `<tr><td>${safe(row.masked_email || row.user_id)}</td><td>${statusBadge(row.status)}</td><td>${fmt(row.attempt_count)}</td><td>${safe(when(row.last_attempt_at))}</td><td>${safe(when(row.delivered_at))}</td><td>${safe(when(row.bounced_at || row.complained_at || row.failed_at || row.unsubscribed_at))}</td><td>${safe(row.failure || '—')}</td></tr>`).join('');
    const show = (enabled, value) => enabled || value ? fmt(value || 0) : 'Unavailable';
    shell(`<div class="campaign-inline">${button('Back to campaigns', 'back-list')}${button('Refresh progress', 'refresh-detail')}${button('Preview email', 'preview-detail')}${campaign.status === 'draft' ? button('Edit draft', 'edit', { id }) : ''}</div><section class="panel campaign-panel"><div class="campaign-toolbar"><h2>${safe(campaign.name)}</h2>${statusBadge(campaign.status)}</div><p>${safe(campaign.subject || 'No subject')}</p><dl class="campaign-definitions"><div><dt>Audience</dt><dd>${safe(audience_label || ui.segments[campaign.audience?.segment]?.[0] || '—')}</dd></div><div><dt>Scheduled</dt><dd>${safe(when(campaign.scheduled_at))}</dd></div><div><dt>Started</dt><dd>${safe(when(campaign.started_at))}</dd></div><div><dt>Completed</dt><dd>${safe(when(campaign.completed_at))}</dd></div></dl><div id="campaignAnalytics" ${campaign.status === 'draft' ? 'hidden' : ''}><h3>Delivery analytics</h3>${metrics([
      ['Targeted', fmt(campaign.recipient_count)], ['Queued', fmt(campaign.status === 'cancelled' ? 0 : Math.max(0, campaign.recipient_count - (c.settled || 0)))], ['Accepted', fmt(c.accepted || 0)], ['Delivered', fmt(c.delivered || 0)], ['Bounced', fmt(c.bounced || 0)], ['Failed', fmt(c.failed || 0)], ['Spam complaints', fmt(c.complained || 0)], ['Unsubscribed', fmt(c.unsubscribed || 0)], ['Skipped', fmt(c.skipped || 0)], ['Unique recipients who clicked', show(campaign.click_tracking, c.clicked)], ['Click rate', pct(campaign.click_tracking && c.delivered ? 100 * (c.clicked_delivered || 0) / c.delivered : null)], ['Telegram invitation clicks', show(campaign.click_tracking, c.telegram)], ['Open rate', pct(campaign.open_tracking && c.delivered ? 100 * (c.opened_delivered || 0) / c.delivered : null)],
    ])}${trackingDescription}</div><div id="campaignDetailPreview" hidden>${previewBox()}</div></section><section class="panel campaign-panel"><h2>Recipient delivery</h2>${table('Recipient delivery', ['Recipient', 'Status', 'Attempts', 'Last attempt', 'Delivered', 'Last recorded outcome', 'Failure information'], rows, 'Recipient records appear when preparation starts.')}${next ? button('Load more recipients', 'more-recipients') : ''}</section>`, false);
    if (analytics && !preserve && campaign.status !== 'draft') root.querySelector('#campaignAnalytics').scrollIntoView({ block: 'nearest' });
  }

  async function saveDraft() {
    copyFromForm();
    const draft = ui.draft;
    const { campaign } = await post('save', { ...draft, operation_id: ui.operation });
    ui.draft = campaign;
    return campaign;
  }

  async function launch(action) {
    if (!root.querySelector('[name="confirmed"]').checked) throw new Error('Confirm the reviewed content and audience first.');
    copyFromForm();
    const schedule = action === 'schedule' ? new Date(ui.schedule).getTime() : null;
    if (action === 'schedule' && (!Number.isFinite(schedule) || schedule <= Date.now() + 60000)) throw new Error('Choose a time at least one minute ahead.');
    const scheduled_at = schedule ? new Date(schedule).toISOString() : null;
    if (!ui.pendingLaunch || ui.pendingLaunch.action !== action || ui.pendingLaunch.scheduled_at !== scheduled_at) {
      const draft = await saveDraft();
      ui.pendingLaunch = { action, id: draft.id, revision: draft.revision, operation_id: crypto.randomUUID(), confirmed: true, scheduled_at,
        audience_fingerprint: ui.review.fingerprint, preview_fingerprint: ui.preview.fingerprint };
    }
    const { campaign } = await post(action, ui.pendingLaunch);
    ui.pendingLaunch = null;
    await loadDetail(campaign.id);
    notify(action === 'schedule' ? 'Campaign scheduled.' : 'Campaign queued for delivery.');
  }

  function editCommand(command, value) {
    const editor = root.querySelector('#campaignEditor');
    if (!editor) return;
    editor.focus();
    if (ui.selection && editor.contains(ui.selection.commonAncestorContainer)) {
      const selection = document.getSelection();
      selection.removeAllRanges();
      selection.addRange(ui.selection);
    }
    document.execCommand(command, false, value);
    ui.draft.content = editor.innerHTML;
  }

  function renderMatches(users) {
    ui.picks = [...new Map([...ui.picks, ...users].map(row => [row.id, row])).values()];
    root.querySelector('#campaignSearchResults').innerHTML = users.length ? `<ul class="campaign-selected">${users.map(row => `<li><span>${safe(row.name || row.email)}<small>${safe(row.email)}</small></span>${button('Select', 'pick', { id: row.id })}</li>`).join('')}</ul>` : '<p class="campaign-help">No eligible accounts match this search.</p>';
  }

  async function handle(action, id) {
    switch (action) {
      case 'section': return loadSection(id);
      case 'new': if (!Object.keys(ui.segments).length) ui.segments = (await get('')).segments; return newWizard();
      case 'new-template': return newWizard({}, true);
      case 'edit-template': return newWizard(ui.templates.find(item => item.id === id), true);
      case 'use-template': {
        if (!Object.keys(ui.segments).length) ui.segments = (await get('')).segments;
        const { name, subject, content, community_cta, community_url, community_text, preview_text, sender_name, reply_to } = ui.templates.find(item => item.id === id);
        return newWizard({ name, subject, content, community_cta, community_url, community_text, preview_text, sender_name, reply_to });
      }
      case 'duplicate-template': await post(action, { id, operation_id: crypto.randomUUID() }); return loadSection('templates');
      case 'delete-template': {
        const template = ui.templates.find(item => item.id === id);
        if (!window.confirm(`Delete the template “${template.name}”?`)) return;
        await post(action, { id, revision: template.revision }); return loadSection('templates');
      }
      case 'back-list': return loadSection(ui.screen === 'template' ? 'templates' : 'campaigns');
      case 'refresh': return loadCampaigns();
      case 'more': return loadCampaigns(true);
      case 'view': return loadDetail(id);
      case 'detail-analytics': return loadDetail(id, '', true);
      case 'refresh-detail': return loadDetail(ui.detail.id, '', ui.detail.analytics);
      case 'more-recipients': return loadDetail(ui.detail.id, ui.detail.next, ui.detail.analytics, true);
      case 'preview-detail': {
        const preview = await post('preview', ui.detail.campaign);
        root.querySelector('#campaignDetailPreview').hidden = false;
        return setPreview(preview);
      }
      case 'edit': {
        if (!Object.keys(ui.segments).length) ui.segments = (await get('')).segments;
        return newWizard((await get('detail', { id })).campaign);
      }
      case 'duplicate': await post(action, { id, operation_id: crypto.randomUUID() }); await loadCampaigns(); return notify('Duplicated as an unsent draft.');
      case 'delete':
      case 'cancel': {
        const row = ui.rows.find(item => item.id === id);
        const prompt = action === 'cancel' ? 'Cancel this scheduled send?' : 'Delete this unsent draft?';
        if (!window.confirm(prompt)) return;
        await post(action, { id, revision: row.revision }); await loadCampaigns();
        return notify(action === 'cancel' ? 'Scheduled campaign cancelled.' : 'Draft deleted.');
      }
      case 'save-settings': await post(action, { telegram_url: root.querySelector('[name="telegram_url"]').value }); return notify('Community settings saved.');
      case 'sync-suppressions': { const result = await post(action); return notify(`${fmt(result.imported)} Resend suppression records checked.`); }
      case 'save': {
        copyFromForm();
        if (ui.screen === 'template') { await post('save-template', { ...ui.draft, operation_id: ui.operation }); await loadSection('templates'); return notify('Template saved.'); }
        await saveDraft(); return notify('Draft saved.');
      }
      case 'previous-step': copyFromForm(); ui.step--; ui.pendingLaunch = null; return renderWizard();
      case 'next-step': {
        copyFromForm();
        if (!ui.draft.name.trim()) throw new Error('Enter an internal campaign name first.');
        if (ui.step === 3) {
          if (!ui.draft.subject.trim() || !ui.draft.content.replace(/<[^>]*>/g, '').trim() && !/<img\b/.test(ui.draft.content)) throw new Error('Enter a subject and email content before review.');
          [ui.review, ui.preview] = await Promise.all([post('audience', { audience: ui.draft.audience }), post('preview', ui.draft)]);
        }
        ui.step++; return renderWizard();
      }
      case 'count-draft':
      case 'count-segment': {
        copyAudience();
        const { eligible, excluded } = await post('audience', { audience: action === 'count-draft' ? ui.draft.audience : ui.segmentAudience });
        root.querySelector('#campaignCount').textContent = `${fmt(eligible)} eligible · ${fmt(excluded)} excluded`;
        return;
      }
      case 'search': return renderMatches((await get('search', { q: root.querySelector('[name="search"]').value })).users);
      case 'pick':
      case 'unpick': {
        copyAudience();
        const audience = ui.screen === 'wizard' ? ui.draft.audience : ui.segmentAudience;
        audience.user_ids = action === 'pick' ? [...new Set([...audience.user_ids, id])] : audience.user_ids.filter(value => value !== id);
        return ui.screen === 'wizard' ? renderWizard() : renderSegments();
      }
      case 'preview': copyFromForm(); ui.preview = await post('preview', ui.draft); return setPreview(ui.preview);
      case 'test': {
        copyFromForm();
        const test = root.querySelector('[name="test_email"]');
        if (!test.checkValidity() || !ui.testEmail.trim()) throw new Error('Enter a valid test address.');
        const fingerprint = JSON.stringify([ui.draft, ui.testEmail]);
        if (ui.testOperation?.fingerprint !== fingerprint) ui.testOperation = { fingerprint, id: crypto.randomUUID() };
        await post('test', { ...ui.draft, test_email: ui.testEmail, operation_id: ui.testOperation.id });
        ui.testOperation = null;
        return notify('Resend accepted the test email.');
      }
      case 'send':
      case 'schedule': return launch(action);
      default: return undefined;
    }
  }

  async function run(action, id) {
    if (ui.busy) return;
    ui.busy = true;
    root.setAttribute('aria-busy', 'true');
    notify(''); notify('', true);
    try { await handle(action, id); }
    catch (error) { notify(error.message, true); }
    finally { ui.busy = false; root.removeAttribute('aria-busy'); }
  }

  root.addEventListener('click', event => {
    const control = event.target.closest('button');
    if (!control) return;
    if (control.dataset.editorCommand) return editCommand(control.dataset.editorCommand);
    const action = control.dataset.campaignAction;
    if (action === 'narrow' || action === 'wide') {
      ui.narrow = action === 'narrow';
      root.querySelector('.campaign-frame-wrap')?.classList.toggle('campaign-mobile', ui.narrow);
      return;
    }
    if (action?.startsWith('tool-')) {
      const dialog = root.querySelector('#campaignLinkDialog');
      if (action === 'tool-close') return dialog.close();
      ui.tool = action;
      root.querySelector('#campaignLinkTitle').textContent = action === 'tool-image' ? 'Insert image' : action === 'tool-cta' ? 'Insert CTA button' : 'Insert link';
      root.querySelector('#campaignLinkForm').reset();
      root.querySelector('#campaignLinkError').hidden = true;
      return dialog.showModal();
    }
    if (action) void run(action, control.dataset.id);
  });

  root.addEventListener('change', event => {
    const name = event.target.name;
    if (name === 'segment') { copyAudience(); if (ui.screen === 'wizard') renderWizard(); else renderSegments(); }
    if (name === 'history_status') { ui.filter = event.target.value; void run('refresh'); }
    if (name === 'block_format' && event.target.value) { editCommand('formatBlock', event.target.value); event.target.value = ''; }
    if (name === 'variable' && event.target.value) { editCommand('insertText', `{{${event.target.value}}}`); event.target.value = ''; }
  });
  document.addEventListener('selectionchange', () => {
    const editor = root.querySelector('#campaignEditor');
    const selection = document.getSelection();
    if (editor && selection.rangeCount && editor.contains(selection.anchorNode) && editor.contains(selection.focusNode)) ui.selection = selection.getRangeAt(0).cloneRange();
  });
  root.addEventListener('paste', event => {
    if (!event.target.closest('#campaignEditor')) return;
    event.preventDefault();
    editCommand('insertText', event.clipboardData.getData('text/plain'));
  });
  root.addEventListener('drop', event => { if (event.target.closest('#campaignEditor')) event.preventDefault(); });
  root.addEventListener('submit', event => {
    if (event.target.id !== 'campaignLinkForm') return;
    event.preventDefault();
    const { url, label } = Object.fromEntries(new FormData(event.target));
    const allowVariable = ui.tool !== 'tool-image' && /^\{\{(?:telegram_link|dashboard_url|unsubscribe_url)\}\}$/.test(url);
    try {
      const parsed = allowVariable ? null : new URL(url);
      if (parsed && (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port)) throw new Error();
    } catch {
      const error = root.querySelector('#campaignLinkError');
      error.textContent = 'Enter a valid HTTPS URL.'; error.hidden = false; return;
    }
    root.querySelector('#campaignLinkDialog').close();
    editCommand('insertHTML', ui.tool === 'tool-image' ? `<img src="${safe(url)}" alt="${safe(label)}">` : `<a href="${safe(url)}"${ui.tool === 'tool-cta' ? ' data-cta="true"' : ''}>${safe(label)}</a>`);
  });

  window.MorphlyEmailCampaigns = { open: () => {
    const params = new URLSearchParams(location.search);
    const id = params.get('campaign');
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return void run('section', ui.section);
    shell('<p class="campaign-help">Loading campaign…</p>');
    void run(params.get('analytics') === '1' ? 'detail-analytics' : 'view', id);
  } };
  if (root.closest('.view')?.classList.contains('active') && !document.querySelector('#adminApp').hidden) window.MorphlyEmailCampaigns.open();
})();
