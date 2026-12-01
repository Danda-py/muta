import { spawn, type ChildProcess } from "node:child_process";

/**
 * L'inizio di un trascinamento di file **fuori** dalla ruota: è ciò che
 * permette alla ruota di comparire da sola invece di aspettare il tasto.
 *
 * Non esiste un'API comune ai tre sistemi, e nessuna delle tre è raggiungibile
 * da Electron: ognuna gira in un aiutante separato, che scrive `start` e `end`
 * sul suo stdout. Se un aiutante non c'è — niente `python3`, hook negato, un
 * sistema che non conosciamo — la funzione si spegne da sola e resta il gesto
 * con il tasto: mai un errore che arriva all'utente.
 *
 * - macOS: il pasteboard di trascinamento (`NSPasteboardNameDrag`, che su
 *   macOS 26 è "Apple CFPasteboard drag", non più "AppleDragPasteboard").
 *   Non serve il permesso Accessibilità, perché si legge il pasteboard e non
 *   gli eventi del mouse; il tasto fisico dice quando il trascinamento è finito.
 * - Windows: `SetWinEventHook` fuori processo sugli eventi di drag della
 *   shell (`EVENT_OBJECT_DRAGSTART`/`DRAGCANCEL`/`DRAGCOMPLETE`), filtrati
 *   sulle finestre di Esplora file: trascinare testo in un editor non deve
 *   far comparire la ruota.
 * - Linux X11: XFixes sulle notifiche di proprietà di `XdndSelection`, che il
 *   sorgente prende quando comincia un trascinamento. Wayland non espone
 *   niente di equivalente: lì vale il gesto con il tasto.
 */

/** Riga dell'aiutante → segnale. Esportata perché i test la interroghino. */
export function dragSignal(line: string): "start" | "end" | null {
  const value = line.trim();
  return value === "start" || value === "end" ? value : null;
}

export interface DragWatcherHandlers {
  onStart(): void;
  onEnd(): void;
}

export interface DragWatcher {
  stop(): void;
}

const MAC_HELPER = `
ObjC.import("AppKit");
var app = Application.currentApplication();
app.includeStandardAdditions = true;
function emit(line) {
  var data = $(line + "\\n").dataUsingEncoding($.NSUTF8StringEncoding);
  $.NSFileHandle.fileHandleWithStandardOutput.writeData(data);
}
// Il nome del pasteboard di trascinamento è cambiato su macOS 26
// ("Apple CFPasteboard drag" invece di "AppleDragPasteboard"): si chiede la
// costante ad AppKit invece di scrivere il nome a mano, così vale su tutte le
// versioni.
var boardName = $.NSPasteboardNameDrag;
if (!boardName) boardName = "AppleDragPasteboard";
var board = $.NSPasteboard.pasteboardWithName(boardName);
var wanted = ["public.file-url", "NSFilenamesPboardType", "com.apple.pasteboard.promised-file-url"];
function carriesFiles() {
  var types = board.types;
  if (!types) return false;
  for (var i = 0; i < types.count; i += 1) {
    var name = ObjC.unwrap(types.objectAtIndex(i));
    if (wanted.indexOf(name) !== -1) return true;
  }
  return false;
}
// Il cambio di changeCount dice che il dragboard è stato toccato, non che i
// tipi siano già leggibili: il contatore sale sullo svuotamento, i tipi
// arrivano subito dopo. Per un attimo si continua quindi a controllare,
// invece di guardare una volta sola.
var seen = board.changeCount;
var active = false;
var graceUntil = 0;
for (;;) {
  var count = board.changeCount;
  if (count !== seen) {
    seen = count;
    graceUntil = Date.now() + 1200;
  }
  if (!active && Date.now() <= graceUntil && carriesFiles()) {
    active = true;
    graceUntil = 0;
    emit("start");
  }
  if (active && ($.NSEvent.pressedMouseButtons & 1) === 0) { active = false; emit("end"); }
  delay(0.06);
}
`;

const WINDOWS_HELPER = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class MutaDragWatch {
  public delegate void WinEventProc(IntPtr hook, uint evt, IntPtr hwnd, int idObject, int idChild, uint thread, uint time);

  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventProc proc, uint pid, uint tid, uint flags);
  [DllImport("user32.dll")] static extern bool PeekMessage(out MSG msg, IntPtr hwnd, uint min, uint max, uint remove);
  [DllImport("user32.dll")] static extern int GetMessage(out MSG msg, IntPtr hwnd, uint min, uint max);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int max);

  [StructLayout(LayoutKind.Sequential)]
  public struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y; public uint extra; }

  static WinEventProc callback;
  static readonly string[] shells = { "CabinetWClass", "ExploreWClass", "Progman", "WorkerW" };

  public static void Run() {
    MSG first;
    PeekMessage(out first, IntPtr.Zero, 0, 0, 0);
    callback = OnEvent;
    SetWinEventHook(0x8021, 0x8023, IntPtr.Zero, callback, 0, 0, 0);
    MSG msg;
    while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) { }
  }

  static bool FromShell(IntPtr hwnd) {
    if (hwnd == IntPtr.Zero) return true;
    IntPtr root = GetAncestor(hwnd, 2);
    if (root == IntPtr.Zero) root = hwnd;
    StringBuilder name = new StringBuilder(256);
    if (GetClassName(root, name, name.Capacity) == 0) return true;
    string cls = name.ToString();
    foreach (string shell in shells) { if (cls == shell) return true; }
    return false;
  }

  static void OnEvent(IntPtr hook, uint evt, IntPtr hwnd, int idObject, int idChild, uint thread, uint time) {
    if (evt == 0x8021) {
      if (!FromShell(hwnd)) return;
      Console.Out.WriteLine("start");
      Console.Out.Flush();
    } else {
      Console.Out.WriteLine("end");
      Console.Out.Flush();
    }
  }
}
"@
[MutaDragWatch]::Run()
`;

const LINUX_HELPER = `
import ctypes, ctypes.util, sys, time

def library(*names):
    for name in names:
        candidate = ctypes.util.find_library(name) or name
        try:
            return ctypes.CDLL(candidate)
        except OSError:
            pass
    return None

x11 = library("X11", "libX11.so.6")
xfixes = library("Xfixes", "libXfixes.so.3")
if x11 is None or xfixes is None:
    sys.exit(1)

class SelectionEvent(ctypes.Structure):
    _fields_ = [
        ("type", ctypes.c_int),
        ("serial", ctypes.c_ulong),
        ("send_event", ctypes.c_int),
        ("display", ctypes.c_void_p),
        ("window", ctypes.c_ulong),
        ("subtype", ctypes.c_int),
        ("owner", ctypes.c_ulong),
        ("selection", ctypes.c_ulong),
        ("timestamp", ctypes.c_ulong),
        ("selection_timestamp", ctypes.c_ulong),
    ]

class Event(ctypes.Union):
    _fields_ = [
        ("type", ctypes.c_int),
        ("selection", SelectionEvent),
        ("pad", ctypes.c_long * 24),
    ]

x11.XOpenDisplay.restype = ctypes.c_void_p
x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
x11.XDefaultRootWindow.restype = ctypes.c_ulong
x11.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
x11.XInternAtom.restype = ctypes.c_ulong
x11.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
x11.XPending.argtypes = [ctypes.c_void_p]
x11.XNextEvent.argtypes = [ctypes.c_void_p, ctypes.POINTER(Event)]
x11.XFlush.argtypes = [ctypes.c_void_p]
x11.XQueryPointer.argtypes = [
    ctypes.c_void_p,
    ctypes.c_ulong,
    ctypes.POINTER(ctypes.c_ulong),
    ctypes.POINTER(ctypes.c_ulong),
    ctypes.POINTER(ctypes.c_int),
    ctypes.POINTER(ctypes.c_int),
    ctypes.POINTER(ctypes.c_int),
    ctypes.POINTER(ctypes.c_int),
    ctypes.POINTER(ctypes.c_uint),
]
xfixes.XFixesQueryExtension.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int)]
xfixes.XFixesQueryExtension.restype = ctypes.c_int
xfixes.XFixesSelectSelectionInput.argtypes = [
    ctypes.c_void_p,
    ctypes.c_ulong,
    ctypes.c_ulong,
    ctypes.c_ulong,
]

display = x11.XOpenDisplay(None)
if not display:
    sys.exit(1)
root = x11.XDefaultRootWindow(display)
event_base = ctypes.c_int()
error_base = ctypes.c_int()
if not xfixes.XFixesQueryExtension(display, ctypes.byref(event_base), ctypes.byref(error_base)):
    sys.exit(1)
selection = x11.XInternAtom(display, b"XdndSelection", 0)
if not selection:
    sys.exit(1)
xfixes.XFixesSelectSelectionInput(display, root, selection, 1)
x11.XFlush(display)

def left_button_down():
    root_return = ctypes.c_ulong()
    child_return = ctypes.c_ulong()
    root_x = ctypes.c_int()
    root_y = ctypes.c_int()
    win_x = ctypes.c_int()
    win_y = ctypes.c_int()
    mask = ctypes.c_uint()
    if not x11.XQueryPointer(
        display,
        root,
        ctypes.byref(root_return),
        ctypes.byref(child_return),
        ctypes.byref(root_x),
        ctypes.byref(root_y),
        ctypes.byref(win_x),
        ctypes.byref(win_y),
        ctypes.byref(mask),
    ):
        return False
    return bool(mask.value & 0x100)

event = Event()
active = False
while True:
    while x11.XPending(display) > 0:
        x11.XNextEvent(display, ctypes.byref(event))
        if (
            event.type == event_base.value
            and event.selection.subtype == 0
            and event.selection.selection == selection
            and event.selection.owner
            and not active
        ):
            active = True
            print("start", flush=True)
    if active and not left_button_down():
        active = False
        print("end", flush=True)
    time.sleep(0.06)
`;

/** Comando dell'aiutante per questa piattaforma, o `null` se non c'è. */
function helper(): { file: string; args: string[] } | null {
  if (process.platform === "darwin") {
    return { file: "osascript", args: ["-l", "JavaScript", "-e", MAC_HELPER] };
  }
  if (process.platform === "win32") {
    return {
      file: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        // `-EncodedCommand` vuole UTF-16LE in base64: così il C# dentro
        // l'here-string non passa dalle virgolette della riga di comando.
        Buffer.from(WINDOWS_HELPER, "utf16le").toString("base64"),
      ],
    };
  }
  if (process.platform === "linux") {
    // Wayland puro non ha un modo per sapere che un'altra app ha cominciato
    // un trascinamento: senza X11 la funzione resta quella del tasto.
    if (!process.env.DISPLAY) return null;
    return { file: "python3", args: ["-c", LINUX_HELPER] };
  }
  return null;
}

/**
 * Avvia l'aggancio. Ritorna `null` quando la piattaforma non ne ha uno (o non
 * c'è un display): chi chiama non deve fare niente di diverso.
 */
export function watchFileDrags(handlers: DragWatcherHandlers): DragWatcher | null {
  const command = helper();
  if (!command) return null;

  let child: ChildProcess | null = null;
  let stopped = false;
  let failures = 0;
  let restart: NodeJS.Timeout | null = null;

  const launch = (): void => {
    if (stopped) return;
    const startedAt = Date.now();
    const running = spawn(command.file, command.args, {
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    child = running;

    let pendingLine = "";
    running.stdout?.setEncoding("utf8");
    running.stdout?.on("data", (chunk: string) => {
      pendingLine += chunk;
      let newline = pendingLine.indexOf("\n");
      while (newline !== -1) {
        const signal = dragSignal(pendingLine.slice(0, newline));
        pendingLine = pendingLine.slice(newline + 1);
        if (signal === "start") handlers.onStart();
        else if (signal === "end") handlers.onEnd();
        newline = pendingLine.indexOf("\n");
      }
    });

    // Un aiutante che si spegne subito (binario assente, permesso negato) non
    // va rilanciato per sempre: dopo tre tentativi si smette, in silenzio.
    let settled = false;
    const settle = (): void => {
      if (settled) return;
      settled = true;
      if (child === running) child = null;
      if (stopped) return;
      // Un aiutante vissuto a lungo e poi caduto si rilancia; uno che muore
      // appena avviato (binario assente, permesso negato) no, oltre tre volte.
      const lived = Date.now() - startedAt;
      failures = lived > 60_000 ? 0 : failures + 1;
      if (failures >= 3) {
        console.warn("MUTA: aggancio dei trascinamenti non disponibile su questo sistema");
        return;
      }
      restart = setTimeout(launch, failures === 0 ? 1000 : 5000);
    };
    running.on("error", settle);
    running.on("exit", settle);
  };

  launch();

  return {
    stop(): void {
      stopped = true;
      if (restart) clearTimeout(restart);
      restart = null;
      if (child) {
        child.kill();
        child = null;
      }
    },
  };
}
