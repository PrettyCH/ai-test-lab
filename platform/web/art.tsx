export function Art({ phone }: { phone: boolean }) {
  const color = phone ? '#13a48c' : '#7061f6'
  return <svg className="art" viewBox="0 0 242 186" aria-hidden="true" fill="none">
    <defs>
      <linearGradient id={phone ? 'ridge' : 'violet'} x2=".4" y2="1">
        <stop stopColor={phone ? '#aef1dc' : '#998aff'}/><stop offset="1" stopColor={phone ? '#ebfcf4' : '#5348db'}/>
      </linearGradient>
      <pattern id={phone ? 'mint' : 'lilac'} width="10" height="10" patternUnits="userSpaceOnUse">
        <circle cx="4" cy="4" r="1" fill={color} opacity=".27"/>
      </pattern>
    </defs>
    <circle cx="146" cy="94" r="76" fill={color} opacity=".065"/>
    <circle cx="146" cy="94" r="91" stroke={color} opacity=".14"/>
    <rect x="24" y="35" width="205" height="119" fill={phone ? 'url(#mint)' : 'url(#lilac)'}/>
    {phone ? <>
      <g transform="translate(91 15) rotate(10 48 78)">
        <rect y="9" x="-5" width="92" height="153" rx="17" fill="#3fbaad" opacity=".24"/>
        <rect y="4" x="-2" width="92" height="153" rx="17" fill="#398980"/>
        <rect width="92" height="153" rx="17" fill="white" stroke="#66b5a8" strokeWidth="2"/>
        <rect x="7" y="7" width="78" height="139" rx="11" fill="#eff9f6"/>
        <path fill="url(#ridge)" d="M7 18q0-11 11-11h56q11 0 11 11v66H7Z"/>
        <circle cx="61" cy="36" r="10" fill="#fff9c8"/>
        <path d="M7 64 34 35 63 68 85 53V88H7Z" fill="#65cbb6"/>
        <path d="m26 44 8-9 9 10-9-4Z" fill="white"/>
        <path d="m7 80 20-16 15 7 24-21 19 14v25H7Z" fill="#25aa99"/>
        <path d="m7 72 26 7 17-3 35-6v18H7Z" fill="#198977"/>
        <path d="M47 88q-23-6 4-8t-3-7" stroke="#b9fce1" strokeWidth="2" strokeLinecap="round"/>
        <rect x="32" y="10" width="28" height="6" rx="3" fill="#37746e"/>
        <path d="M16 98h36m-36 11h53" stroke="#92d7c9" strokeWidth="5" strokeLinecap="round"/>
        <rect x="14" y="120" width="64" height="14" rx="6" fill="#2db49f"/>
        <path d="M38 127h17" stroke="white" strokeWidth="3" strokeLinecap="round"/>
      </g>
      <g transform="translate(55 77) rotate(-8)">
        <rect y="4" width="46" height="46" rx="13" fill="#1e9887" opacity=".22"/>
        <rect width="46" height="46" rx="13" fill="white"/>
        <path d="M23 37s11-10 11-17a11 11 0 1 0-22 0c0 7 11 17 11 17" fill="#20bca2"/>
        <circle cx="23" cy="20" r="4" fill="white"/>
      </g>
    </> : <>
      <g transform="translate(43 42) rotate(-7 80 54)">
        <rect y="13" width="155" height="109" rx="12" fill="#6f65de" opacity=".15"/>
        <rect y="5" width="155" height="109" rx="12" fill="#a69af8"/>
        <rect width="155" height="109" rx="12" fill="white" stroke="#b9b4ff" strokeWidth="1.5"/>
        <path d="M0 21v-9Q0 0 12 0h131q12 0 12 12v9Z" fill="url(#violet)"/>
        {[11,20,29].map(x => <circle key={x} cx={x} cy="11" r="2.6" fill="white" opacity=".85"/>)}
        <rect x="43" y="7" width="99" height="8" rx="4" fill="white" opacity=".28"/>
        <rect x="11" y="31" width="47" height="67" rx="5" fill="#f1efff"/>
        <rect x="17" y="37" width="34" height="10" rx="3" fill="#c7bfff"/>
        <path stroke="#dcd7ff" strokeWidth="5" strokeLinecap="round" d="M21 56h20m-20 10h26m-26 10h16"/>
        <rect x="68" y="31" width="76" height="39" rx="5" fill="#e9e6ff"/>
        <path d="m75 61 16-13 13 6 20-14 13 5" stroke="#8474f8" strokeWidth="4" strokeLinejoin="round" strokeLinecap="round"/>
        <rect x="68" y="78" width="34" height="20" rx="5" fill="url(#violet)"/>
        <rect x="110" y="78" width="34" height="20" rx="5" fill="#efedff"/>
      </g>
      <path d="m136 115 14 44 8-14 14 12 6-7-14-12 14-6Z" fill="#5548cc" stroke="white" strokeWidth="3" strokeLinejoin="round"/>
    </>}
    <g transform={phone ? 'translate(195 100)' : 'translate(183 43)'}>
      <circle cy="4" r="21" opacity=".17" fill={color}/>
      <circle r="20" fill={color} stroke="white" strokeWidth="3"/>
      <path d="m-8 0 6 6L9-6" stroke="white" strokeLinecap="round" strokeLinejoin="round" strokeWidth="4"/>
    </g>
    <path fill={color} opacity=".58" d="M64 19q0 9-9 9 9 0 9 9 0-9 9-9-9 0-9-9m146 117q0 7-7 7 7 0 7 7 0-7 7-7-7 0-7-7"/>
  </svg>
}
