/* ENTRA: organizer and staff sign in. Always needs the second lock. */
(function () {
  'use strict';
  const { html, put, $, qs, api, store, safeNext } = ENTRA;
  const staff = !!qs('staff'); // the link in a team invitation
  const forScanner = !staff && /^\/scanner(?:[?#]|$)/.test(qs('next') || '');
  const doc = (id, name) => html`<a class="link" href="/legal#${id}" target="_blank" rel="noopener">${name}</a>`, basic = html`I accept the ${doc('terms', 'Terms of Service')} and the ${doc('privacy', 'Privacy notice')}.`;
  put('#art', ENTRA.poster(forScanner ? 'gate scanner' : 'organizers on stage'));
  ENTRA.signIn($('#auth'), {
    title: staff ? 'Join your team' : forScanner ? 'Gate scanner sign in' : 'Sign in to sell', lead: staff ? 'New here? Choose New account and use the email your invitation was sent to.' : forScanner ? 'Check guests in with any phone camera, even without a signal. Sign in as an organizer, manager or gate staff.' : 'For organizers, managers, finance and gate staff.',
    signupTitle: staff ? 'Create your sign-in' : 'Start selling', signupLead: staff ? 'Use the email your invitation was sent to.' : 'Pick a plan now. You can change it whenever you like.',
    google: true, signup: true, need2fa: true, plans: !staff, note: html`Looking for tickets you bought? <a class="link" href="/ticket">My tickets</a>`,
    kind: staff ? 'staff' : 'merchant',
    terms: { staff: [basic], merchant: [basic, html`I accept the ${doc('sales-agreement', 'ENTRA Merchant Sales Agreement')}. Buyers pay into my own Stripe account, and I answer for refunds and chargebacks.`] },
    done: async () => {
      const me = await api('merchant?action=me', { stay: true });
      if (me.role === 'gate') { location.replace('/scanner'); return; }
      const picked = qs('plan') === 'premium' ? { plan: 'premium', period: qs('period') === 'month' ? 'month' : 'year' } : null;
      if (picked) store.set('want', picked);
      // Setup first for a new organizer. Someone on Free who came for Premium goes straight to it.
      const start = me.role === 'owner' && me.plan.id === 'free' && (!me.org.plan_chosen_at || picked);
      location.replace(start ? '/merchant/onboarding?step=plan' : safeNext(qs('next'), '/merchant/dashboard?welcome=1'));
    },
  });
})();
