/* ENTRA: sign in for the ENTRA team. Always needs the second lock. */
ENTRA.put('#art', ENTRA.poster('control room 7'));
ENTRA.signIn(ENTRA.$('#auth'), {
  title: 'ENTRA team', lead: 'Only addresses on the admin list can go further.', signup: true, need2fa: true,
  signupTitle: 'Set up your admin sign-in', signupLead: 'Use the address on the admin list.',
  done: async () => { await ENTRA.api('admin?action=overview', { stay: true }); location.replace(ENTRA.safeNext(ENTRA.qs('next'), '/admin')); },
});
