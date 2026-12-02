/**
 * Configurazione di packaging.
 *
 * Electron è la stessa app su macOS, Windows e Linux, ma i binari nativi
 * (sharp) sono per piattaforma: il pacchetto va costruito **su** ogni sistema
 * operativo, non incrociato. Per questo ogni pacchetto si costruisce sulla
 * usa una matrice di runner.
 *
 * Firma: electron-builder legge le credenziali dall'ambiente e non dal
 * repository. Se non trova un certificato, firma saltata (l'app parte solo
 * con "Apri" dal menu contestuale). Con le variabili giuste firma e notarizza
 * senza toccare questo file:
 *
 *   macOS    CSC_LINK, CSC_KEY_PASSWORD (+ APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD,
 *            APPLE_TEAM_ID per la notarizzazione)
 *   Windows  WIN_CSC_LINK, WIN_CSC_KEY_PASSWORD (o CSC_LINK come fallback)
 *   Linux    AppImage non ha una firma propria: si firma il file con GPG
 *            (vedi README) o si distribuisce via repository firmato.
 */

const notarize = Boolean(
  process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID,
);

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: "com.muta.convertitore",
  productName: "MUTA",
  copyright: "Copyright © 2026 MUTA",

  directories: {
    output: "release",
    buildResources: "build",
  },

  // Da dove arriva un aggiornamento: le release di questo repository. Con
  // questa voce electron-builder scrive anche `latest*.yml`, i metadati che
  // l'app installata legge per sapere se c'è una versione nuova. Il download
  // dei pacchetti lo fa GitHub: nessun server nostro da mantenere.
  publish: [{ provider: "github", owner: "Danda-py", repo: "muta" }],

  // Dentro il pacchetto entra solo ciò che serve a runtime: la CLI compilata,
  // la finestra e le dipendenze di produzione. Test e sorgenti restano fuori.
  files: ["dist/**/*", "package.json", "!**/*.map", "!**/*.d.ts"],
  asar: true,
  // sharp carica un binario nativo: dentro l'archivio asar non partirebbe.
  // pdfkit legge i suoi .afm come file: meglio lasciarli leggibili.
  asarUnpack: ["node_modules/sharp/**/*", "node_modules/@img/**/*", "node_modules/pdfkit/**/*"],

  artifactName: "${productName}-${version}-${os}-${arch}.${ext}",

  // Nessun `arch` esplicito: si costruisce per l'architettura della macchina.
  // sharp porta con sé un binario nativo per piattaforma **e** architettura:
  // chiedere arm64 su un host Intel produrrebbe un pacchetto che non parte.
  // Per avere entrambe le architetture servono i binari @img di entrambe
  // (vedi README) oppure una build per runner.
  mac: {
    category: "public.app-category.productivity",
    target: ["dmg", "zip"],
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements: "build/entitlements.mac.plist",
    entitlementsInherit: "build/entitlements.mac.plist",
    notarize,
  },

  dmg: {
    title: "MUTA ${version}",
    contents: [
      { x: 140, y: 200, type: "file" },
      { x: 400, y: 200, type: "link", path: "/Applications" },
    ],
  },

  win: {
    target: ["nsis", "portable"],
  },

  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    shortcutName: "MUTA",
    artifactName: "${productName}-${version}-setup.${ext}",
  },

  linux: {
    target: ["AppImage", "tar.gz"],
    category: "Utility",
    synopsis: "Converti file dicendo a cosa ti servono",
    description:
      "MUTA converte immagini, documenti e dati in locale: scegli un intento (web, stampa, archivio) e decide formato e qualità per te. L'originale non viene mai modificato.",
  },
};
