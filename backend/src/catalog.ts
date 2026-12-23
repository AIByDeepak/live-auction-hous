/** Synthetic demo data. Prices are invented for this project and are not real sale records. */
export const CATALOG: Record<string, [title: string, typicalDollars: number][]> = {
  Cameras: [['Canon AE-1 35mm film camera', 160], ['Nikon FM2 film camera body', 290], ['Leica M3 rangefinder camera', 1450], ['Polaroid SX-70 folding camera', 210], ['Rolleiflex 2.8F twin lens camera', 1600], ['Pentax K1000 with 50mm lens', 130], ['Olympus OM-1 with 50mm lens', 170], ['Hasselblad 500C/M medium format camera', 1250]],
  Watches: [['Seiko SKX007 dive watch', 260], ['Omega Seamaster 1968 automatic watch', 980], ['Casio G-Shock DW-5600 watch', 60], ['Tissot PRX quartz watch', 270], ['Citizen Promaster dive watch', 190], ['Hamilton Khaki Field mechanical watch', 340], ['Seiko 5 automatic field watch', 110]],
  'Musical instruments': [['Fender Player Stratocaster electric guitar', 620], ['Gibson Les Paul Studio electric guitar', 1050], ['Yamaha FG800 acoustic guitar', 170], ['Korg MS-20 mini synthesizer', 430], ['Roland Juno-106 synthesizer', 1700], ['Epiphone Dot semi-hollow guitar', 380], ['Fender Blues Junior guitar amp', 420]],
  Furniture: [['Mid-century teak lounge chair', 480], ['Walnut writing desk with drawers', 390], ['Bentwood cafe chair', 95], ['Brass arc floor lamp', 210], ['Oak extending dining table', 560], ['Industrial steel workshop stool', 75], ['Rattan peacock chair', 180]],
  'Vinyl records': [['Jazz LP collection, 25 records', 220], ['First pressing soul LP, 1967', 140], ['Psychedelic rock LP box set', 180], ['Classical symphony box set, 9 LPs', 55], ['Reggae 7-inch singles, lot of 40', 130], ['Film soundtrack LP, sealed', 45]],
  Ceramics: [['Studio pottery stoneware vase', 120], ['Blue and white porcelain bowl', 90], ['Raku fired tea bowl', 75], ['Hand-thrown ceramic teapot', 85], ['Large celadon glazed plate', 150], ['Art pottery vase, signed', 260]],
  Electronics: [['Sony Walkman WM-D6C cassette player', 310], ['Nintendo Game Boy with 5 games', 120], ['Technics SL-1200 turntable', 640], ['Braun T3 pocket radio', 270], ['Marantz 2230 stereo receiver', 520], ['Sega Mega Drive console, boxed', 140]],
  Books: [['Illustrated world atlas, 1922 edition', 95], ['Science fiction first edition novel', 240], ['Botanical prints book, 48 plates', 180], ['Leather-bound poetry set, 6 books', 130], ['Architecture monograph, first edition', 110]],
};
const svg = (bg: string, art: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect width="400" height="300" fill="${bg}"/>${art}</svg>`;
const I = '#14213d', W = '#fbfaf5';
/** Plain illustrations drawn for the demo, one per category. */
export const ART: Record<string, string> = {
  Cameras: svg('#b9d3e6', `<rect x="95" y="105" width="210" height="120" rx="12" fill="${I}"/><rect x="165" y="82" width="70" height="30" rx="5" fill="${I}"/><rect x="95" y="130" width="210" height="58" fill="#8a5a3b"/><circle cx="200" cy="165" r="50" fill="${W}"/><circle cx="200" cy="165" r="38" fill="${I}"/><circle cx="200" cy="165" r="20" fill="#5b8db0"/><rect x="112" y="92" width="26" height="14" rx="3" fill="#c94f3d"/>`),
  Watches: svg('#e8d5b0', `<rect x="168" y="25" width="64" height="250" rx="14" fill="#8a5a3b"/><circle cx="200" cy="150" r="74" fill="${I}"/><circle cx="200" cy="150" r="60" fill="${W}"/><path d="M200 150V106M200 150l30 18" stroke="${I}" stroke-width="7" stroke-linecap="round"/><path d="M200 98v8M200 194v8M148 150h8M244 150h8" stroke="#c94f3d" stroke-width="5"/><rect x="272" y="142" width="12" height="16" rx="3" fill="${I}"/>`),
  'Musical instruments': svg('#f0b9a0', `<g transform="rotate(-38 200 150)"><rect x="190" y="-5" width="20" height="150" fill="#8a5a3b"/><rect x="182" y="-32" width="36" height="34" rx="6" fill="${I}"/><ellipse cx="200" cy="165" rx="50" ry="42" fill="#c94f3d"/><ellipse cx="200" cy="225" rx="68" ry="54" fill="#c94f3d"/><circle cx="200" cy="180" r="19" fill="${I}"/><rect x="176" y="228" width="48" height="9" fill="${I}"/><path d="M196 0v230M204 0v230" stroke="${W}" stroke-width="1.5"/></g>`),
  Furniture: svg('#bcd3bd', `<path d="M140 60h110l12 105H128z" fill="#c98a4b"/><rect x="112" y="160" width="172" height="30" rx="9" fill="#8a5a3b"/><path d="M128 190l-16 72M268 190l16 72M160 190l-6 60M236 190l6 60" stroke="${I}" stroke-width="10" stroke-linecap="round"/><path d="M165 75l-4 78M195 75v78M226 75l4 78" stroke="#8a5a3b" stroke-width="6"/>`),
  'Vinyl records': svg('#d9c4e2', `<rect x="70" y="60" width="180" height="180" fill="#c94f3d"/><path d="M70 240L250 60v180z" fill="#e9a23b"/><circle cx="250" cy="150" r="84" fill="${I}"/><g fill="none" stroke="#3a4a70" stroke-width="2"><circle cx="250" cy="150" r="70"/><circle cx="250" cy="150" r="56"/><circle cx="250" cy="150" r="44"/></g><circle cx="250" cy="150" r="28" fill="#e9a23b"/><circle cx="250" cy="150" r="5" fill="${W}"/>`),
  Ceramics: svg('#f3e0a8', `<path d="M168 50h64l-8 40c50 26 62 66 50 108-8 32-26 52-48 58h-52c-22-6-40-26-48-58-12-42 0-82 50-108z" fill="${W}"/><path d="M129 160c45 22 97 22 142 0M126 185c48 22 100 22 148 0" fill="none" stroke="#3f6fa3" stroke-width="9"/><circle cx="200" cy="132" r="13" fill="#3f6fa3"/><ellipse cx="200" cy="50" rx="32" ry="8" fill="${I}"/>`),
  Electronics: svg('#a9d6cf', `<rect x="75" y="80" width="250" height="145" rx="14" fill="${W}"/><circle cx="145" cy="152" r="48" fill="${I}"/><circle cx="145" cy="152" r="24" fill="#5b8db0"/><rect x="215" y="105" width="88" height="38" rx="4" fill="#e9a23b"/><path d="M255 105v38" stroke="#c94f3d" stroke-width="4"/><circle cx="233" cy="182" r="15" fill="${I}"/><circle cx="285" cy="182" r="15" fill="#c94f3d"/><path d="M290 80l26-52" stroke="${I}" stroke-width="5"/>`),
  Books: svg('#e6c3c0', `<g transform="rotate(-6 200 150)"><rect x="95" y="190" width="215" height="38" rx="4" fill="${I}"/><rect x="110" y="150" width="190" height="38" rx="4" fill="#3f7a5d"/><rect x="100" y="110" width="200" height="38" rx="4" fill="#c94f3d"/><rect x="125" y="72" width="165" height="36" rx="4" fill="#e9a23b"/><path d="M130 190v38M140 150v38M130 110v38M150 72v36" stroke="${W}" stroke-width="5"/></g>`),
};
export function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
