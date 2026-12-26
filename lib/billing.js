// ============================================================
// ENTRA: lib/billing.js  (Premium, on Stripe Billing)
// Prices live in the plans table. The matching Stripe product,
// prices and customer portal are created the first time they are
// needed, so nothing has to be set up by hand in Stripe.
// ============================================================
const { APP_URL, siteUrl, stripeClient, stripeMode, one } = require('./server');

const idOf = (v) => (v && typeof v === 'object' ? v.id : v) || null;
const PRODUCT = 'entra_premium';
const LOOKUP = { month: 'entra_premium_month', year: 'entra_premium_year' };
const ACTIVE = ['active', 'trialing', 'past_due'];

async function product() {
  try { return (await stripeClient().products.create({ id: PRODUCT, name: 'ENTRA Premium', description: 'Unlimited tickets, lower fees, analytics, reports, promo codes and staff sign-ins.' })).id; }
  catch (e) { if (e.code === 'resource_already_exists') return PRODUCT; throw e; }
}

// Finds or creates the Stripe price for one interval. A changed price makes a
// new Stripe price, and people who already subscribe keep the one they have.
async function priceFor(supabase, interval) {
  const plan = one(await supabase.from('plans').select('*').eq('id', 'premium'));
  const amount = interval === 'year' ? plan.yearly_price_cents : plan.monthly_price_cents;
  const found = (await stripeClient().prices.list({ lookup_keys: [LOOKUP[interval]], active: true, limit: 1 })).data[0];
  if (found && found.unit_amount === amount && found.currency === 'myr') return found.id;
  const p = await stripeClient().prices.create({
    product: found ? idOf(found.product) : await product(), currency: 'myr', unit_amount: amount, recurring: { interval },
    lookup_key: LOOKUP[interval], transfer_lookup_key: true, nickname: interval === 'year' ? 'Premium, yearly' : 'Premium, monthly',
  });
  return p.id;
}

// The page where an organizer changes card, switches monthly or yearly,
// downloads invoices and cancels.
async function portalConfig(supabase) {
  const prices = [await priceFor(supabase, 'month'), await priceFor(supabase, 'year')], key = `portal_${stripeMode()}`;
  const saved = one(await supabase.from('system_state').select('value').eq('key', key));
  if (saved && saved.value.prices && saved.value.prices.join() === prices.join()) return saved.value.id;
  const c = await stripeClient().billingPortal.configurations.create({
    business_profile: { headline: 'ENTRA Premium', privacy_policy_url: `${APP_URL}/legal#privacy`, terms_of_service_url: `${APP_URL}/legal#terms` },
    features: {
      customer_update: { enabled: true, allowed_updates: ['email', 'name', 'address', 'phone', 'tax_id'] },
      invoice_history: { enabled: true }, payment_method_update: { enabled: true },
      subscription_cancel: { enabled: true, mode: 'at_period_end', cancellation_reason: { enabled: true, options: ['too_expensive', 'missing_features', 'switched_service', 'unused', 'other'] } },
      subscription_update: { enabled: true, default_allowed_updates: ['price'], proration_behavior: 'always_invoice', products: [{ product: PRODUCT, prices }] },
    },
  });
  await supabase.from('system_state').upsert({ key, value: { id: c.id, prices }, updated_at: new Date().toISOString() });
  return c.id;
}

async function checkoutUrl(supabase, org, email, interval, back) {
  const meta = { kind: 'plan', org_id: org.id };
  const s = await stripeClient().checkout.sessions.create({
    mode: 'subscription', line_items: [{ price: await priceFor(supabase, interval), quantity: 1 }],
    ...(org.stripe_customer_id ? { customer: org.stripe_customer_id } : { customer_email: email }),
    client_reference_id: org.id, metadata: meta, subscription_data: { metadata: meta }, allow_promotion_codes: true,
    success_url: siteUrl(back, 'upgraded={CHECKOUT_SESSION_ID}'), cancel_url: siteUrl(back),
  });
  return s.url;
}

async function portalUrl(supabase, org, back, change) {
  const s = await stripeClient().billingPortal.sessions.create({
    customer: org.stripe_customer_id, configuration: await portalConfig(supabase), return_url: siteUrl(back),
    ...(change && org.stripe_subscription_id ? { flow_data: { type: 'subscription_update', subscription_update: { subscription: org.stripe_subscription_id } } } : {}),
  });
  return s.url;
}

// Always reads the subscription fresh, because Stripe may deliver events out of order.
async function syncSubscription(supabase, subscriptionId) {
  const sub = await stripeClient().subscriptions.retrieve(subscriptionId);
  const orgId = sub.metadata && sub.metadata.org_id;
  if (!orgId) return null;
  const org = one(await supabase.from('organizations').select('id, name, owner_email, plan_id, stripe_subscription_id').eq('id', orgId));
  if (!org) return null;
  const active = ACTIVE.includes(sub.status);
  // An old subscription ending must not remove a newer one.
  if (!active && org.stripe_subscription_id !== sub.id) return null;
  const item = (sub.items && sub.items.data && sub.items.data[0]) || {}, ends = sub.current_period_end || item.current_period_end;
  const recurring = (item.price && item.price.recurring) || (item.plan && { interval: item.plan.interval }) || {};
  const patch = {
    plan_status: active && sub.cancel_at_period_end ? 'ending' : sub.status,
    plan_renews_at: active && ends ? new Date(ends * 1000).toISOString() : null,
    plan_interval: active ? (recurring.interval === 'year' ? 'year' : 'month') : null,
    stripe_subscription_id: active ? sub.id : null,
    stripe_customer_id: idOf(sub.customer),
  };
  if (active) patch.plan_chosen_at = new Date().toISOString();
  // Enterprise is set by your team, never by a subscription.
  if (org.plan_id !== 'enterprise') patch.plan_id = active ? 'premium' : 'free';
  const { error } = await supabase.from('organizations').update(patch).eq('id', orgId);
  if (error) throw error;
  return { org, patch, ended: !active && org.plan_id === 'premium' };
}

// Used when your team moves someone to a contract or back to Free. They keep
// what they already paid for, and are not charged again.
async function stopSubscription(org) {
  if (org.stripe_subscription_id) await stripeClient().subscriptions.update(org.stripe_subscription_id, { cancel_at_period_end: true });
}

module.exports = { syncSubscription, stopSubscription, checkoutUrl, portalUrl, priceFor, idOf };
