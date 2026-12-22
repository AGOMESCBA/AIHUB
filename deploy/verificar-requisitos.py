"""Valida os requisitos diretos, inclusive extras, sem iniciar o Master Crypto."""
import importlib
from importlib.metadata import version
from pathlib import Path
import sys

from pip._vendor.packaging.requirements import Requirement
from pip._vendor.packaging.utils import canonicalize_name


def conferir(req):
    instalada = version(req.name)
    if not req.specifier.contains(instalada, prereleases=True):
        raise RuntimeError(f"{req} incompatível com {instalada}")


def verificar(arquivo):
    from importlib.metadata import requires

    for linha in Path(arquivo).read_text(encoding="utf-8-sig").splitlines():
        texto = linha.partition("#")[0].strip()
        if not texto:
            continue
        req = Requirement(texto)
        if req.marker and not req.marker.evaluate():
            continue
        conferir(req)
        for extra in req.extras:
            for item in requires(req.name) or []:
                dep = Requirement(item)
                if dep.marker and dep.marker.evaluate({"extra": extra}):
                    conferir(dep)
        importlib.import_module(canonicalize_name(req.name).replace("-", "_"))


if __name__ == "__main__":
    verificar(sys.argv[1])
