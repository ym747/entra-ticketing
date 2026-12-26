/* ENTRA: buyer sign in */
ENTRA.put('#art', ENTRA.poster('buyers welcome'));
ENTRA.signIn(ENTRA.$('#auth'), {
  title: 'See your tickets', lead: 'Sign in with the email you buy with.', signupTitle: 'Create your account', signupLead: 'Keep every ticket in one place.',
  google: true, signup: true, magic: true,
  kind: 'buyer', terms: { buyer: [ENTRA.html`I accept the <a class="link" href="/legal#terms" target="_blank" rel="noopener">Terms of Service</a> and the <a class="link" href="/legal#privacy" target="_blank" rel="noopener">Privacy notice</a>.`] }, note: ENTRA.html`Selling tickets? <a class="link" href="/merchant/login">Organizer sign in</a>`,
  done: () => { location.replace(ENTRA.safeNext(ENTRA.qs('next'), '/ticket')); },
});
