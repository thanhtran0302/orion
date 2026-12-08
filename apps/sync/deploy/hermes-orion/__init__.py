"""OrionSpace : joindre un fichier à une page, dans le navigateur de l'agent (verrou.sh, docs/securite.md).

Les outils de navigation de Hermes n'ont rien pour remplir un champ « Choisir un fichier », et la boîte de dialogue de
Chrome est fermée (elle parcourrait le disque du serveur). browser_upload pose le fichier directement dans le champ
(`agent-browser upload`), et seulement un fichier des dossiers que l'agent peut envoyer (ORION_DOSSIERS_ENVOYABLES : les
documents de l'utilisateur et son dossier de travail), jamais un autre fichier de la machine.

Le dossier de travail est celui du bac à sable, où l'agent écrit ce qu'il veut, liens compris (ORION_DOSSIER_TRAVAIL) :
un fichier de ce dossier est ouvert sans suivre de lien, vérifié une fois ouvert, puis copié dans un dossier que le bac
à sable ne voit pas. Le navigateur lit cette copie au moment d'envoyer le formulaire : elle reste un jour.
"""

from __future__ import annotations

import json
import os
import secrets
import shutil
import stat
import time
from pathlib import Path

COPY_MAX_AGE_S = 24 * 3600

SCHEMA = {
    "name": "browser_upload",
    "description": (
        "Joint un ou plusieurs fichiers à un champ « Choisir un fichier » de la page ouverte dans ton navigateur, par sa "
        "référence (prise dans browser_snapshot, par exemple @e12). La boîte de dialogue de fichiers du navigateur ne "
        "s'ouvre pas : c'est le seul moyen d'envoyer un fichier sur un site. Seulement les documents de l'utilisateur "
        "(leur chemin est dans ta liste de documents) et les fichiers de ton dossier de travail."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "ref": {"type": "string", "description": "La référence du champ de fichier, par exemple @e12."},
            "paths": {
                "type": "array",
                "items": {"type": "string"},
                "description": "Les chemins absolus des fichiers à joindre.",
            },
        },
        "required": ["ref", "paths"],
    },
}


def _roots(name: str) -> list[Path]:
    return [Path(p).resolve() for p in os.environ.get(name, "").split(":") if p.strip()]


def _under(path: Path, roots: list[Path]) -> bool:
    return any(path == root or path.is_relative_to(root) for root in roots)


def _copies() -> Path:
    """Le dossier des copies, hors du bac à sable ; les copies de plus d'un jour partent."""
    folder = Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes") / "orion-envois"
    folder.mkdir(mode=0o700, exist_ok=True)
    now = time.time()
    for old in folder.iterdir():
        try:
            if now - old.stat().st_mtime > COPY_MAX_AGE_S:
                shutil.rmtree(old, ignore_errors=True)
        except OSError:
            pass
    return folder


def _prepare(raw: object) -> str:
    """Le chemin que le navigateur lira. ValueError : ce fichier ne peut pas partir."""
    if not isinstance(raw, str) or not raw.startswith("/") or "\0" in raw:
        raise ValueError(f"« {raw} » : il faut le chemin absolu du fichier.")
    allowed = _roots("ORION_DOSSIERS_ENVOYABLES")
    refused = ValueError(f"« {raw} » n'est ni un document de l'utilisateur, ni un fichier de ton dossier de travail.")
    try:
        real = Path(raw).resolve(strict=True)
    except (OSError, RuntimeError):
        raise ValueError(f"« {raw} » n'existe pas.") from None
    if not _under(real, allowed):
        raise refused
    if not _under(real, _roots("ORION_DOSSIER_TRAVAIL")):
        if not real.is_file():
            raise refused
        return str(real)
    try:
        fd = os.open(real, os.O_RDONLY | os.O_NOFOLLOW)
    except OSError:
        raise refused from None
    try:
        # Le fichier vraiment ouvert : un dossier remplacé par un lien entre-temps mènerait ailleurs.
        if not stat.S_ISREG(os.fstat(fd).st_mode) or not _under(Path(os.readlink(f"/proc/self/fd/{fd}")), allowed):
            raise refused
        folder = _copies() / secrets.token_hex(8)
        folder.mkdir(mode=0o700)
        copy = folder / real.name
        with os.fdopen(os.dup(fd), "rb") as source, open(copy, "xb") as target:
            shutil.copyfileobj(source, target, 1024 * 1024)
        return str(copy)
    finally:
        os.close(fd)


def _on_the_mac(task_id: str | None) -> bool:
    """La réponse navigue dans le navigateur du Mac de l'utilisateur : les fichiers, eux, sont ici. Comme le routeur de
    Hermes (tools/browser_extension_router.py) : une identité ne suffit pas (toute requête de l'API en a une), il faut
    qu'un navigateur se soit branché sur cette session, en ligne ou non."""
    try:
        from gateway.browser_control_broker import browser_control_enabled, get_browser_control_broker
        from tools.browser_extension_router import _bound_identity

        if not browser_control_enabled():
            return False
        session_id, principal_id, transport_family = _bound_identity()
        if not principal_id or not transport_family:
            return False
        broker = get_browser_control_broker()
        identity = dict(session_id=session_id, task_id=task_id, principal_id=principal_id, transport_family=transport_family)
        if broker.scope_for_session(**identity) is not None:
            return True
        registered = getattr(broker, "lane_registered", None)
        return bool(callable(registered) and registered(**identity))
    except Exception:
        return False


def _upload(params: dict, task_id: str | None = None, **kwargs) -> str:
    del kwargs
    ref = str(params.get("ref") or "").strip()
    paths = params.get("paths")
    if isinstance(paths, str):
        paths = [paths]
    if not ref or not isinstance(paths, list) or not paths:
        return json.dumps({"success": False, "error": "Il faut la référence du champ (ref) et au moins un chemin (paths)."})
    if _on_the_mac(task_id):
        return json.dumps({
            "success": False,
            "error": "Tu navigues dans le navigateur du Mac de l'utilisateur : joindre un fichier ne marche que dans "
            "le navigateur du serveur. Demande-lui de joindre le fichier lui-même.",
        })
    try:
        files = [_prepare(p) for p in paths]
    except ValueError as e:
        return json.dumps({"success": False, "error": str(e)})
    from tools import browser_tool

    element = browser_tool._at_ref(ref)
    return browser_tool._guarded_action(
        task_id, "upload", "upload", [element, *files],
        {"uploaded": [Path(p).name for p in paths], "element": element},
        f"Impossible de joindre le fichier à {element}.",
    )


def register(ctx) -> None:
    ctx.register_tool(name="browser_upload", toolset="orion", schema=SCHEMA, handler=_upload, emoji="📎")
