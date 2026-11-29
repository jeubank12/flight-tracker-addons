// Friendly names for the board. Short enough to fit 21 characters.

export const TYPE_NAMES = {
  // Airliners
  B737: "737-700", B738: "737-800", B739: "737-900", B38M: "737 MAX 8", B39M: "737 MAX 9",
  B3XM: "737 MAX 10", B752: "757-200", B753: "757-300", B762: "767-200", B763: "767-300",
  B764: "767-400", B772: "777-200", B77L: "777F / 200LR", B77W: "777-300ER", B788: "787-8",
  B789: "787-9", B78X: "787-10", B744: "747-400", B748: "747-8", A319: "A319", A320: "A320",
  A321: "A321", A20N: "A320neo", A21N: "A321neo", A306: "A300 freighter", A332: "A330-200",
  A333: "A330-300", A339: "A330neo", A359: "A350-900", A35K: "A350-1000", A388: "A380",
  BCS1: "A220-100", BCS3: "A220-300", MD11: "MD-11", E170: "Embraer 170", E75L: "Embraer 175",
  E75S: "Embraer 175", E190: "Embraer 190", E195: "Embraer 195", E290: "E190-E2", E295: "E195-E2",
  E145: "Embraer 145", E135: "Embraer 135", CRJ2: "CRJ-200", CRJ7: "CRJ-700", CRJ9: "CRJ-900",
  DH8D: "Dash 8-400", SW4: "Metroliner", B190: "Beech 1900", D328: "Dornier 328",
  // Business
  E55P: "Phenom 300", E50P: "Phenom 100", E545: "Praetor 500", E550: "Praetor 600",
  C25A: "Citation CJ2", C25B: "Citation CJ3", C25C: "Citation CJ4", C56X: "Citation Excel",
  C68A: "Citation Latitude", C700: "Citation Longitude", C750: "Citation X", C510: "Citation Mustang",
  C501: "Citation I", C550: "Citation II", C560: "Citation V", CL30: "Challenger 300",
  CL35: "Challenger 350", CL60: "Challenger 600", GLEX: "Global Express", GL5T: "Global 5000",
  GL7T: "Global 7500", GLF4: "Gulfstream IV", GLF5: "Gulfstream V", GLF6: "Gulfstream G650",
  F2TH: "Falcon 2000", F900: "Falcon 900", FA7X: "Falcon 7X", LJ35: "Learjet 35", LJ45: "Learjet 45",
  LJ60: "Learjet 60", PC12: "Pilatus PC-12", PC24: "Pilatus PC-24", TBM7: "TBM 700", TBM8: "TBM 850",
  TBM9: "TBM 900", SF50: "Cirrus Vision Jet", EA50: "Eclipse 500", BE20: "King Air 200",
  BE30: "King Air 300", B350: "King Air 350", BE9L: "King Air 90", PRM1: "Premier I", PIAT: "Piaggio Avanti",
  P180: "Piaggio Avanti", K100: "Kodiak 100",
  // Light / helicopters
  C172: "Cessna 172", C182: "Cessna 182", C152: "Cessna 152", C177: "Cardinal", C72R: "Cessna 172RG",
  P28A: "Piper Cherokee", PA24: "Piper Comanche", PA44: "Piper Seminole", PA46: "Piper Malibu",
  SR20: "Cirrus SR20", SR22: "Cirrus SR22", S22T: "Cirrus SR22T", DA40: "Diamond DA40",
  BE35: "Bonanza", BE36: "Bonanza", RV10: "Van's RV-10", M20T: "Mooney", DHC6: "Twin Otter",
  AS50: "AStar helicopter", EC35: "EC135 helicopter", EC45: "EC145 helicopter", B407: "Bell 407",
  A109: "AW109 helicopter", GLID: "Glider",
  // Military
  C17: "C-17 Globemaster", C5M: "C-5M Galaxy", C130: "C-130 Hercules", C30J: "C-130J Hercules",
  K35R: "KC-135 tanker", KC46: "KC-46 tanker", KC10: "KC-10 tanker", E3TF: "E-3 AWACS",
  B52: "B-52 bomber", B1: "B-1 bomber", B2: "B-2 bomber", F16: "F-16", F15: "F-15", F35: "F-35",
  F22: "F-22 Raptor", A10: "A-10", T38: "T-38 Talon", T6: "T-6 Texan II", TEX2: "T-6 Texan II",
  T53: "T-53A trainer", H60: "Black Hawk", UH60: "Black Hawk", CH47: "Chinook", V22: "Osprey",
  C12: "C-12 Huron", C21: "C-21 Learjet", C40: "C-40", C32: "C-32", C37A: "C-37", P8: "P-8 Poseidon",
};

export const OPERATORS = {
  SWA: "Southwest", SKW: "SkyWest", UAL: "United", AAL: "American", DAL: "Delta", FFT: "Frontier",
  AAY: "Allegiant", ASA: "Alaska", JBU: "JetBlue", NKS: "Spirit", SCX: "Sun Country", ENY: "Envoy",
  RPA: "Republic", ASH: "Mesa", EDV: "Endeavor", CPZ: "Compass", GJS: "GoJet", FDX: "FedEx",
  UPS: "UPS", ATN: "ATI cargo", GTI: "Atlas Air", ABX: "ABX cargo", KAL: "Korean Air",
  WJA: "WestJet", ACA: "Air Canada", ROU: "Air Canada Rouge", POE: "Porter", VOI: "Volaris",
  AMX: "Aeromexico", EJA: "NetJets", LXJ: "Flexjet", XSR: "XOJET", WUP: "Wheels Up",
  RCH: "USAF Air Mobility", CNV: "US Navy", PAT: "US Army", BBQ: "Charter",
  CAP: "Civil Air Patrol", LIFELN: "Life flight",
};

/** Types worth a bonus when nearby: heavies, freighters, rarities. */
export const NOTABLE = new Set([
  "B744", "B748", "A388", "B77W", "B77L", "B772", "B788", "B789", "B78X", "A332", "A333", "A339",
  "A359", "A35K", "MD11", "A306", "B762", "B763", "B764", "C17", "C5M", "K35R", "KC46", "KC10",
  "E3TF", "B52", "B1", "B2", "C130", "C30J", "V22", "CH47", "DC10", "DC3", "AN12", "AN24", "IL76",
  "CONC", "P8", "F22", "F35", "F16", "F15", "A10", "T38",
]);

export function typeName(code) {
  if (!code) return "";
  return TYPE_NAMES[code] || code;
}

export function operatorName(callsign, ownOp) {
  if (callsign) {
    const m = /^([A-Z]{3,6}?)\d/.exec(callsign);
    if (m && OPERATORS[m[1]]) return OPERATORS[m[1]];
    if (callsign.startsWith("LIFELN")) return OPERATORS.LIFELN;
  }
  if (ownOp) {
    if (/AERO CLUB/i.test(ownOp)) return "USAF Aero Club";
    if (/CIVIL AIR PATROL/i.test(ownOp)) return "Civil Air Patrol";
    return ownOp.length > 21 ? ownOp.slice(0, 21) : ownOp;
  }
  return "";
}
