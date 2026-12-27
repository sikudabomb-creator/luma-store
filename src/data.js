export const PRODUCT = {
  name: 'Luma Arc',
  freeShippingThreshold: 45,
  flatShipping: 4.95,
  expressShipping: 12,
};

export const COLORS = {
  terracotta: {
    name: 'Terracotta',
    blurb: 'Warm, sun-baked clay',
    hex: '#b5532f',
    image: '/images/studio-terracotta.jpg',
  },
  oat: {
    name: 'Oat',
    blurb: 'Soft, creamy neutral',
    hex: '#d3bc9d',
    image: '/images/studio-oat.jpg',
  },
  olive: {
    name: 'Olive',
    blurb: 'Quiet garden green',
    hex: '#596044',
    image: '/images/studio-olive.jpg',
  },
};

export const DEFAULT_COLOR = 'terracotta';
export const DEFAULT_BUNDLE = 'solo';
export const DEFAULT_FINISH_VIEW = 'finish';

export const GALLERY = [
  {
    id: 'finish',
    label: 'Finish',
    caption: 'The full Luma Arc, shown in your selected finish.',
  },
  {
    id: 'detail',
    label: 'Lens',
    image: '/images/detail.jpg',
    caption: 'The tilting sunset lens glows in amber, rose and ember.',
  },
  {
    id: 'lifestyle',
    label: 'At home',
    image: '/images/lifestyle-dusk.jpg',
    caption: 'A soft wash of golden light for the hours after dark.',
  },
];

export const BUNDLES = [
  {
    id: 'solo',
    name: 'One Luma',
    includes: '1 × Luma Arc · USB-C cable · linen pouch',
    price: 39,
    compareAt: 52,
    badge: null,
    units: 1,
  },
  {
    id: 'case',
    name: 'Luma + Travel Case',
    includes: '1 × Luma Arc · padded travel case · USB-C cable · linen pouch',
    price: 49,
    compareAt: 67,
    badge: 'Most loved',
    units: 1,
  },
  {
    id: 'pair',
    name: 'Two Lumas',
    includes: '2 × Luma Arc · 2 USB-C cables · 2 linen pouches',
    price: 72,
    compareAt: 104,
    badge: 'Save $32',
    units: 2,
  },
];

export const POLICIES = {
  shipping: {
    title: 'Shipping & delivery',
    html: `
      <p>Every order is packed and dispatched by our fulfilment partner within 1–2 business days. When your parcel leaves the warehouse, we email you a tracking link.</p>
      <h3>Delivery options</h3>
      <ul>
        <li><strong>Standard:</strong> 5–8 business days after dispatch. Free on orders of $45 or more, otherwise $4.95.</li>
        <li><strong>Express:</strong> 2–4 business days after dispatch. $12 on every order.</li>
      </ul>
      <h3>Where we ship</h3>
      <p>We ship to the United States, Canada, the United Kingdom and Australia. Delivery times are estimates and do not include weekends or public holidays.</p>
      <h3>Packaging</h3>
      <p>Luma travels in unbranded protective packaging to keep it safe and reduce waste. Your lamp, cable and pouch are packed inside.</p>
      <p>Questions about a delivery? Email <a href="mailto:{{SUPPORT_EMAIL}}">{{SUPPORT_EMAIL}}</a> with your order number.</p>
    `,
  },
  returns: {
    title: '30-night glow trial',
    html: `
      <p>Live with Luma for 30 nights. If it does not make your evenings softer, you can return it for a full refund.</p>
      <h3>How it works</h3>
      <ul>
        <li>Email us within 30 nights of delivery with your order number.</li>
        <li>We send a prepaid return label and simple packing steps.</li>
        <li>Once the lamp reaches us in its original condition, your refund goes back to your original payment method within 5–10 business days.</li>
      </ul>
      <h3>Warranty</h3>
      <p>The one-year warranty covers LED, battery and charging faults. Send a photo and your order number and we will repair or replace the lamp.</p>
      <p>To start a return or warranty claim, email <a href="mailto:{{SUPPORT_EMAIL}}">{{SUPPORT_EMAIL}}</a>.</p>
    `,
  },
  privacy: {
    title: 'Privacy',
    html: `
      <p>We collect only what we need to fulfil your order and support you after it arrives.</p>
      <h3>What we store</h3>
      <ul>
        <li><strong>Order details:</strong> your name, email, phone number, shipping address, items and order total.</li>
        <li><strong>Payment details:</strong> handled by Stripe. Card numbers never reach our servers.</li>
        <li><strong>Emails:</strong> order confirmations and shipping updates are sent through our email provider.</li>
      </ul>
      <h3>How long we keep it</h3>
      <p>We keep order records for as long as needed for fulfilment, returns, warranty and tax duties. Your cart stays in your browser until you clear it.</p>
      <h3>Your choices</h3>
      <p>You can ask to view, correct or delete your personal data by emailing <a href="mailto:{{SUPPORT_EMAIL}}">{{SUPPORT_EMAIL}}</a>.</p>
    `,
  },
  contact: {
    title: 'Talk to a human',
    html: `
      <p>Questions about a finish, an order or a return? Our small support team is here Monday to Friday, 9am–5pm Pacific Time.</p>
      <h3>Email</h3>
      <p><a href="mailto:{{SUPPORT_EMAIL}}">{{SUPPORT_EMAIL}}</a></p>
      <p>We reply within one business day. Include your order number if your question is about an existing order.</p>
    `,
  },
};
