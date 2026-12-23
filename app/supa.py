"""Client Supabase minimal (REST) : connexion email/mot de passe, lecture utilisateur, PostgREST.

Toutes les requêtes utilisent le jeton de l'utilisateur : la RLS de la base existante s'applique.
Une écriture bloquée par la RLS lève SupabaseError avec un message lisible (jamais d'échec silencieux).
"""
from __future__ import annotations

from typing import Any, Optional

import httpx

from app.config import Settings


class SupabaseError(Exception):
    pass


class Supa:
    def __init__(self, settings: Settings, transport: Optional[httpx.BaseTransport] = None):
        self.url = settings.supabase_url.rstrip("/")
        self.anon = settings.supabase_anon_key
        self._transport = transport

    @property
    def configured(self) -> bool:
        return bool(self.url and self.anon)

    def _client(self) -> httpx.Client:
        return httpx.Client(transport=self._transport, timeout=10.0)

    def _headers(self, token: Optional[str]) -> dict[str, str]:
        return {"apikey": self.anon, "Authorization": f"Bearer {token or self.anon}"}

    def sign_in(self, email: str, password: str) -> Optional[str]:
        """Renvoie l'access_token, ou None si identifiants refusés."""
        if not self.configured:
            raise SupabaseError("Supabase non configuré (NEXT_PUBLIC_SUPABASE_URL / _ANON_KEY).")
        try:
            with self._client() as c:
                r = c.post(f"{self.url}/auth/v1/token", params={"grant_type": "password"},
                           headers={"apikey": self.anon}, json={"email": email, "password": password})
        except httpx.HTTPError as e:
            raise SupabaseError("Supabase injoignable.") from e
        if r.status_code in (400, 401, 422):
            return None
        if r.status_code >= 400:
            raise SupabaseError(f"Erreur d'authentification ({r.status_code}).")
        return r.json().get("access_token")

    def get_user(self, token: str) -> Optional[dict[str, Any]]:
        """Utilisateur du jeton (source de vérité), ou None si jeton invalide ou expiré."""
        if not (self.configured and token):
            return None
        try:
            with self._client() as c:
                r = c.get(f"{self.url}/auth/v1/user", headers=self._headers(token))
        except httpx.HTTPError:
            return None
        return r.json() if r.status_code == 200 else None

    def select(self, table: str, token: Optional[str], **params: str) -> list[dict[str, Any]]:
        """GET PostgREST. Ex. select('pfe_offers', t, select='*', status='eq.published')."""
        params.setdefault("select", "*")
        try:
            with self._client() as c:
                r = c.get(f"{self.url}/rest/v1/{table}", params=params, headers=self._headers(token))
        except httpx.HTTPError as e:
            raise SupabaseError("Supabase injoignable.") from e
        if r.status_code >= 400:
            raise SupabaseError(f"Lecture de {table} refusée ({r.status_code}).")
        return r.json()

    # --- écritures (sous RLS) ------------------------------------------------
    def _write(self, method: str, table: str, token: str, values: Optional[dict], filters: dict[str, str]) -> list[dict[str, Any]]:
        headers = {**self._headers(token), "Prefer": "return=representation", "Content-Type": "application/json"}
        try:
            with self._client() as c:
                r = c.request(method, f"{self.url}/rest/v1/{table}", params=filters, headers=headers, json=values)
        except httpx.HTTPError as e:
            raise SupabaseError("Supabase injoignable.") from e
        if r.status_code in (401, 403):
            raise SupabaseError(f"Écriture refusée par la politique RLS sur « {table} ».")
        if r.status_code == 409:
            raise SupabaseError(f"Doublon ou contrainte non respectée sur « {table} ».")
        if r.status_code >= 400:
            raise SupabaseError(f"Écriture impossible sur « {table} » ({r.status_code}).")
        rows = r.json() if r.content else []
        return rows if isinstance(rows, list) else [rows]

    def insert(self, table: str, token: str, row: dict[str, Any]) -> list[dict[str, Any]]:
        rows = self._write("POST", table, token, row, {})
        if not rows:
            raise SupabaseError(f"Insertion non appliquée sur « {table} » (RLS).")
        return rows

    def update(self, table: str, token: str, values: dict[str, Any], **filters: str) -> list[dict[str, Any]]:
        """PATCH. Zéro ligne modifiée = RLS ou identifiant inconnu : on le signale."""
        rows = self._write("PATCH", table, token, values, filters)
        if not rows:
            raise SupabaseError(f"Aucune ligne modifiée sur « {table} » (droits RLS ou élément introuvable).")
        return rows

    def delete(self, table: str, token: str, **filters: str) -> None:
        if not self._write("DELETE", table, token, None, filters):
            raise SupabaseError(f"Aucune ligne supprimée sur « {table} » (droits RLS ou élément introuvable).")
