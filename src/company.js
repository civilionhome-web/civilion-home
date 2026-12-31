// Company settings. One code base serves two separate companies, each with its own
// Supabase project and website. The build picks one with VITE_COMPANY
// (kerala | dubai). If it is not set, the build is the Kerala app, exactly as before.

const COMPANIES = {
  kerala: {
    key: 'kerala',
    appName: 'Civilion Home',
    shortName: 'Civilion',
    brand: 'Civilion',                                   // "registered with Civilion", "Civilion team"
    legalName: 'Civilion Builders and Developers LLP',
    tradeName: 'Civilion Builders and Developers',
    letterFooter: 'Civilion Builders and Developers LLP · 12/720, Agali P.O., Palakkad 678581 · +91 8590 606 404 · civilionbuilders@gmail.com',
    tz: 'Asia/Kolkata',
    tzLabel: 'IST',
    tzAliases: ['Asia/Kolkata', 'Asia/Calcutta'],
    currency: 'INR',
    symbol: '₹',
    locale: 'en-IN',
    shortUnits: 'lakh',                                  // ₹27.56 L / ₹1.25 Cr
    tax: { name: 'GST', rate: 0, trn: '' },              // amounts are entered incl. GST; no tax line on bills
    email: 'civilionbuilders@gmail.com',
    tagline: 'Watch your Kerala home rise, from anywhere.',
    familyHint: 'husband, wife, parents in Kerala…',
    billsNote: 'Bills are in INR. Pay by bank transfer, exchange house or NRE account. Never cash.',
    bankHint: 'Account name: Civilion Builders and Developers LLP\nBank: …\nAccount no: …\nIFSC: …\nSWIFT (for transfers from abroad): …',
    features: { work: true },                            // My work / Team work, Employee + Accountant roles (migration 53)
  },
  dubai: {
    key: 'dubai',
    appName: 'CiviLion Home',
    shortName: 'CiviLion',
    brand: 'CiviLion',
    legalName: 'CiviLion Technical Services L.L.C',
    tradeName: 'CiviLion Technical Services',
    letterFooter: 'CiviLion Technical Services L.L.C · Office 102, Saeed Al Hareb Building, Port Saeed, PO Box 82672, Dubai, UAE · Licence 1515072 · TRN 105019621900003 · 056 583 2145 / 056 532 1978 · civiliontechnicalservicellc@gmail.com',
    tz: 'Asia/Dubai',
    tzLabel: 'UAE',
    tzAliases: ['Asia/Dubai', 'Asia/Muscat'],
    currency: 'AED',
    symbol: 'AED ',
    locale: 'en-AE',
    shortUnits: 'million',                               // AED 1.25 M
    tax: { name: 'VAT', rate: 0.05, trn: '105019621900003' },
    email: 'civiliontechnicalservicellc@gmail.com',
    tagline: 'Follow your project in the UAE, from anywhere.',
    familyHint: 'owner, family, your site engineer…',
    billsNote: 'Bills are in AED and include 5% VAT. Pay by bank transfer or cheque. Never cash.',
    bankHint: 'Account name: CiviLion Technical Services L.L.C\nBank: …\nAccount no: …\nIBAN: …',
    features: { pettyCash: true, labour: true },                       // Dubai-only screens (database: supabase/dubai-only/)
  },
};

const key = (import.meta.env?.VITE_COMPANY || 'kerala').toLowerCase();
export const COMPANY = COMPANIES[key] || COMPANIES.kerala;
export default COMPANY;
