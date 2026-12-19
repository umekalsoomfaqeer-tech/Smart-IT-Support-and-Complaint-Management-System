from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
import hashlib
import secrets
import sqlite3
from typing import Literal

from fastapi import Depends, FastAPI, HTTPException, Query, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field

DATABASE_PATH = Path(__file__).resolve().parents[1] / "data" / "support.db"

app = FastAPI(
    title="Smart IT Support API",
    description="API for IT support requests and complaint management.",
    version="0.2.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "DELETE"],
    allow_headers=["*"],
)


class TicketCreate(BaseModel):
    title: str = Field(min_length=3, max_length=180)
    category: str = Field(min_length=2, max_length=80)
    priority: Literal["Low", "Medium", "High"] = "Medium"
    description: str = Field(default="", max_length=4000)


class TicketUpdate(BaseModel):
    status: Literal["Open", "In progress", "Waiting", "Resolved"] | None = None
    priority: Literal["Low", "Medium", "High"] | None = None
    assignee_id: int | None = None


class TicketCommentCreate(BaseModel):
    body: str = Field(min_length=1, max_length=5000)


class UserRegister(BaseModel):
    full_name: str = Field(min_length=2, max_length=100)
    email: str = Field(min_length=6, max_length=254)
    password: str = Field(min_length=8, max_length=128)


class UserLogin(BaseModel):
    email: str = Field(min_length=6, max_length=254)
    password: str = Field(min_length=8, max_length=128)


class PasswordChange(BaseModel):
    current_password: str = Field(min_length=8, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)


class RoleChange(BaseModel):
    role: Literal["requester", "agent", "admin"]


security = HTTPBearer(auto_error=False)
PASSWORD_ITERATIONS = 310_000


def password_hash(password: str, salt: bytes | None = None) -> str:
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PASSWORD_ITERATIONS)
    return f"{PASSWORD_ITERATIONS}${salt.hex()}${digest.hex()}"


def password_matches(password: str, stored: str) -> bool:
    try:
        iterations, salt, expected = stored.split("$", 2)
        digest = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), int(iterations)).hex()
        return secrets.compare_digest(digest, expected)
    except (ValueError, TypeError):
        return False


def public_user(row: sqlite3.Row) -> dict:
    return {"id": row["id"], "full_name": row["full_name"], "email": row["email"], "role": row["role"]}


def create_session(connection: sqlite3.Connection, user_id: int) -> str:
    token = secrets.token_urlsafe(36)
    token_hash = hashlib.sha256(token.encode()).hexdigest()
    expires_at = (datetime.now(timezone.utc) + timedelta(days=14)).isoformat()
    connection.execute(
        "INSERT INTO user_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
        (token_hash, user_id, expires_at),
    )
    return token


def get_current_user(credentials: HTTPAuthorizationCredentials | None = Depends(security)) -> dict:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(status_code=401, detail="Sign in to continue")
    token_hash = hashlib.sha256(credentials.credentials.encode()).hexdigest()
    now = datetime.now(timezone.utc).isoformat()
    with closing(connect_db()) as connection:
        row = connection.execute(
            """SELECT users.*, user_sessions.token_hash FROM users
            JOIN user_sessions ON user_sessions.user_id = users.id
            WHERE user_sessions.token_hash = ? AND user_sessions.expires_at > ?""",
            (token_hash, now),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=401, detail="Your session expired. Please sign in again")
    user = public_user(row)
    user["token_hash"] = row["token_hash"]
    return user


def require_staff(user: dict = Depends(get_current_user)) -> dict:
    if user["role"] not in ("admin", "agent"):
        raise HTTPException(status_code=403, detail="A support agent account is required")
    return user


def require_admin(user: dict = Depends(get_current_user)) -> dict:
    if user["role"] != "admin":
        raise HTTPException(status_code=403, detail="An administrator account is required")
    return user


def connect_db() -> sqlite3.Connection:
    connection = sqlite3.connect(DATABASE_PATH, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def ticket_to_dict(row: sqlite3.Row) -> dict:
    return {
        "ticket_pk": row["id"],
        "id": row["code"],
        "title": row["title"],
        "category": row["category"],
        "requester": row["requester"],
        "initials": row["initials"],
        "color": row["color"],
        "priority": row["priority"],
        "status": "Cancelled" if row["cancelled_at"] else row["status"],
        "assignee": row["assigned_name"] or row["assignee"] or "Unassigned",
        "description": row["description"],
        "time": row["created_at"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "archived_at": row["archived_at"],
        "cancelled_at": row["cancelled_at"],
    }


def activity_to_dict(row: sqlite3.Row) -> dict:
    name = row["actor"]
    initials = "".join(part[0] for part in name.split()[:2]).upper() or "IT"
    colors = ("blue", "green", "orange", "violet", "pink")
    color = colors[sum(ord(char) for char in name) % len(colors)]
    return {
        "id": row["id"],
        "initials": initials,
        "color": color,
        "name": name,
        "action": row["action"],
        "detail": row["detail"],
        "created_at": row["created_at"],
    }


def initialize_database() -> None:
    DATABASE_PATH.parent.mkdir(parents=True, exist_ok=True)
    with closing(connect_db()) as connection:
        connection.execute(
            """CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                full_name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE COLLATE NOCASE,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL CHECK(role IN ('requester', 'agent', 'admin')),
                created_at TEXT NOT NULL
            )"""
        )
        connection.execute(
            """CREATE TABLE IF NOT EXISTS user_sessions (
                token_hash TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                expires_at TEXT NOT NULL
            )"""
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS tickets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                code TEXT NOT NULL UNIQUE,
                title TEXT NOT NULL,
                category TEXT NOT NULL,
                requester TEXT NOT NULL,
                initials TEXT NOT NULL,
                color TEXT NOT NULL,
                priority TEXT NOT NULL CHECK(priority IN ('Low', 'Medium', 'High')),
                status TEXT NOT NULL CHECK(status IN ('Open', 'In progress', 'Waiting', 'Resolved')),
                assignee TEXT,
                requester_id INTEGER REFERENCES users(id),
                assignee_id INTEGER REFERENCES users(id),
                description TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )
        ticket_columns = {row["name"] for row in connection.execute("PRAGMA table_info(tickets)").fetchall()}
        if "requester_id" not in ticket_columns:
            connection.execute("ALTER TABLE tickets ADD COLUMN requester_id INTEGER REFERENCES users(id)")
        if "assignee_id" not in ticket_columns:
            connection.execute("ALTER TABLE tickets ADD COLUMN assignee_id INTEGER REFERENCES users(id)")
        if "archived_at" not in ticket_columns:
            connection.execute("ALTER TABLE tickets ADD COLUMN archived_at TEXT")
        if "cancelled_at" not in ticket_columns:
            connection.execute("ALTER TABLE tickets ADD COLUMN cancelled_at TEXT")
        connection.execute(
            """CREATE TABLE IF NOT EXISTS activity_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
                actor TEXT NOT NULL,
                action TEXT NOT NULL,
                detail TEXT NOT NULL,
                created_at TEXT NOT NULL
            )"""
        )
        connection.execute(
            """CREATE TABLE IF NOT EXISTS knowledge_articles (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                category TEXT NOT NULL,
                summary TEXT NOT NULL,
                content TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )"""
        )
        connection.execute(
            """CREATE TABLE IF NOT EXISTS ticket_comments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
                user_id INTEGER NOT NULL REFERENCES users(id),
                body TEXT NOT NULL,
                created_at TEXT NOT NULL
            )"""
        )
        count = connection.execute("SELECT COUNT(*) FROM tickets").fetchone()[0]
        if count == 0:
            now = datetime.now(timezone.utc)
            examples = [
                ("INC-2481", "Cannot access shared finance drive", "Access & permissions", "Amelia Brooks", "AB", "violet", "High", "In progress", "Marcus Lee", "", 12),
                ("INC-2480", "Laptop running unusually slowly", "Hardware", "Daniel Kim", "DK", "blue", "Medium", "Open", None, "", 38),
                ("INC-2479", "VPN connection drops after login", "Network", "Priya Shah", "PS", "orange", "High", "In progress", "Jordan Rivera", "", 60),
                ("INC-2478", "Request access to design workspace", "Software", "Noah Williams", "NW", "green", "Low", "Waiting", "Taylor Chen", "", 120),
                ("INC-2477", "Monitor flickering intermittently", "Hardware", "Sofia Martinez", "SM", "pink", "Medium", "Open", None, "", 180),
            ]
            for code, title, category, requester, initials, color, priority, status, assignee, description, minutes_ago in examples:
                created_at = (now - timedelta(minutes=minutes_ago)).isoformat()
                connection.execute(
                    """INSERT INTO tickets
                    (code, title, category, requester, initials, color, priority, status, assignee, description, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (code, title, category, requester, initials, color, priority, status, assignee, description, created_at, created_at),
                )
        event_count = connection.execute("SELECT COUNT(*) FROM activity_events").fetchone()[0]
        if event_count == 0:
            existing = connection.execute("SELECT id, requester, code, title, created_at FROM tickets").fetchall()
            connection.executemany(
                "INSERT INTO activity_events (ticket_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)",
                [(row["id"], row["requester"], "created", f"{row['code']} · {row['title']}", row["created_at"]) for row in existing],
            )
        article_count = connection.execute("SELECT COUNT(*) FROM knowledge_articles").fetchone()[0]
        if article_count == 0:
            updated_at = datetime.now(timezone.utc).isoformat()
            articles = [
                ("Connect to the company Wi-Fi", "Connectivity", "Get your laptop connected to the secure office wireless network.", "1. Open your device’s Wi-Fi settings.\n2. Select the company network: Acme-Secure.\n3. Sign in with your company username and password.\n4. Approve the sign-in with your multi-factor authentication method.\n\nIf you cannot connect, forget the network and try again. Contact IT if your account is locked.", updated_at),
                ("Connect to the company VPN", "Remote access", "Set up a secure connection to company resources when working remotely.", "Before you begin, install the company-approved VPN client from the software portal.\n\n1. Open the VPN client and choose the Acme profile.\n2. Sign in with your company account.\n3. Approve the multi-factor authentication prompt.\n4. Wait for the status to show Connected before opening internal tools.\n\nIf the connection repeatedly drops, include your network type and approximate disconnect time in a support ticket.", updated_at),
                ("Reset your password and check MFA", "Accounts & security", "Recover access to your account and make sure multi-factor authentication is set up.", "1. Visit the company sign-in page and select Forgot password.\n2. Verify your identity using your registered recovery method.\n3. Choose a new password that meets the displayed security requirements.\n4. Sign in again and approve the MFA prompt.\n\nNever share a password or MFA code with anyone, including IT staff. If you did not request a reset, contact the service desk immediately.", updated_at),
                ("Request access to software", "Software & access", "Request an approved application or access to a work workspace.", "1. Create a support ticket and choose Software or Access & permissions.\n2. Include the application or workspace name and the business reason.\n3. Your manager may need to approve the request.\n4. IT will update the ticket when access is granted or if more information is needed.\n\nDo not install unapproved software or share another person’s account.", updated_at),
            ]
            connection.executemany(
                "INSERT INTO knowledge_articles (title, category, summary, content, updated_at) VALUES (?, ?, ?, ?, ?)",
                articles,
            )
        connection.commit()


@app.on_event("startup")
def on_startup() -> None:
    initialize_database()


@app.post("/api/auth/register", status_code=201, tags=["Authentication"])
def register_account(account: UserRegister) -> dict:
    if not account.full_name.strip():
        raise HTTPException(status_code=422, detail="Enter your name")
    email = account.email.strip().lower()
    if "@" not in email or "." not in email.rsplit("@", 1)[-1]:
        raise HTTPException(status_code=422, detail="Enter a valid email address")
    now = datetime.now(timezone.utc).isoformat()
    encoded_password = password_hash(account.password)
    with closing(connect_db()) as connection:
        connection.execute("BEGIN IMMEDIATE")
        if connection.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone():
            raise HTTPException(status_code=409, detail="An account with this email already exists")
        role = "admin" if connection.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0 else "requester"
        cursor = connection.execute(
            "INSERT INTO users (full_name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
            (account.full_name.strip(), email, encoded_password, role, now),
        )
        token = create_session(connection, cursor.lastrowid)
        connection.commit()
        row = connection.execute("SELECT * FROM users WHERE id = ?", (cursor.lastrowid,)).fetchone()
    return {"access_token": token, "token_type": "bearer", "user": public_user(row)}


@app.post("/api/auth/login", tags=["Authentication"])
def login_account(credentials: UserLogin) -> dict:
    with closing(connect_db()) as connection:
        row = connection.execute("SELECT * FROM users WHERE email = ?", (credentials.email.strip().lower(),)).fetchone()
        if row is None or not password_matches(credentials.password, row["password_hash"]):
            raise HTTPException(status_code=401, detail="Email or password is incorrect")
        token = create_session(connection, row["id"])
        connection.commit()
        user = public_user(row)
    return {"access_token": token, "token_type": "bearer", "user": user}


@app.get("/api/auth/me", tags=["Authentication"])
def current_account(user: dict = Depends(get_current_user)) -> dict:
    return {key: value for key, value in user.items() if key != "token_hash"}


@app.post("/api/auth/logout", tags=["Authentication"])
def logout_account(user: dict = Depends(get_current_user)) -> dict[str, str]:
    with closing(connect_db()) as connection:
        connection.execute("DELETE FROM user_sessions WHERE token_hash = ?", (user["token_hash"],))
        connection.commit()
    return {"status": "signed out"}


@app.post("/api/auth/change-password", tags=["Authentication"])
def change_password(payload: PasswordChange, user: dict = Depends(get_current_user)) -> dict[str, str]:
    with closing(connect_db()) as connection:
        row = connection.execute("SELECT password_hash FROM users WHERE id = ?", (user["id"],)).fetchone()
        if row is None or not password_matches(payload.current_password, row["password_hash"]):
            raise HTTPException(status_code=400, detail="Current password is incorrect")
        connection.execute(
            "UPDATE users SET password_hash = ? WHERE id = ?", (password_hash(payload.new_password), user["id"])
        )
        connection.execute("DELETE FROM user_sessions WHERE user_id = ? AND token_hash != ?", (user["id"], user["token_hash"]))
        connection.commit()
    return {"status": "password updated"}


@app.get("/api/users", tags=["Users"])
def list_users(user: dict = Depends(require_staff)) -> list[dict]:
    with closing(connect_db()) as connection:
        rows = connection.execute("SELECT id, full_name, email, role FROM users ORDER BY full_name").fetchall()
    return [dict(row) for row in rows]


@app.patch("/api/users/{user_id}/role", tags=["Users"])
def update_user_role(user_id: int, changes: RoleChange, user: dict = Depends(require_admin)) -> dict:
    if user_id == user["id"] and changes.role != "admin":
        raise HTTPException(status_code=400, detail="You cannot remove your own administrator role")
    with closing(connect_db()) as connection:
        target = connection.execute("SELECT id, role FROM users WHERE id = ?", (user_id,)).fetchone()
        if target is None:
            raise HTTPException(status_code=404, detail="User not found")
        if target["role"] == "admin" and changes.role != "admin":
            admin_count = connection.execute("SELECT COUNT(*) FROM users WHERE role = 'admin'").fetchone()[0]
            if admin_count <= 1:
                raise HTTPException(status_code=400, detail="The service desk must keep at least one administrator")
        cursor = connection.execute("UPDATE users SET role = ? WHERE id = ?", (changes.role, user_id))
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="User not found")
        connection.commit()
        row = connection.execute("SELECT id, full_name, email, role FROM users WHERE id = ?", (user_id,)).fetchone()
    return dict(row)


@app.get("/health", tags=["System"])
def health_check(response: Response) -> dict[str, str]:
    try:
        with closing(connect_db()) as connection:
            connection.execute("SELECT 1").fetchone()
        return {"status": "ok", "service": "smart-it-support-api", "database": "connected"}
    except sqlite3.Error:
        response.status_code = 503
        return {"status": "degraded", "service": "smart-it-support-api", "database": "unavailable"}


@app.get("/api/activity", tags=["System"])
def recent_activity(limit: int = Query(default=5, ge=1, le=100), user: dict = Depends(get_current_user)) -> list[dict]:
    scope = " WHERE tickets.requester_id = ?" if user["role"] == "requester" else ""
    values = (user["id"], limit) if scope else (limit,)
    with closing(connect_db()) as connection:
        rows = connection.execute(
            f"""SELECT activity_events.* FROM activity_events
            JOIN tickets ON tickets.id = activity_events.ticket_id{scope}
            ORDER BY datetime(activity_events.created_at) DESC, activity_events.id DESC LIMIT ?""", values
        ).fetchall()
    return [activity_to_dict(row) for row in rows]


@app.get("/api/articles", tags=["Knowledge base"])
def list_articles(
    search: str | None = Query(default=None, max_length=180),
    category: str | None = Query(default=None, max_length=80),
    user: dict = Depends(get_current_user),
) -> list[dict]:
    clauses: list[str] = []
    values: list[str] = []
    if search and search.strip():
        pattern = f"%{search.strip()}%"
        clauses.append("(title LIKE ? OR summary LIKE ? OR content LIKE ?)")
        values.extend([pattern] * 3)
    if category and category != "All topics":
        clauses.append("category = ?")
        values.append(category)
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with closing(connect_db()) as connection:
        rows = connection.execute(
            f"SELECT * FROM knowledge_articles {where} ORDER BY category, title", values
        ).fetchall()
    return [dict(row) for row in rows]


@app.get("/api/articles/{article_id}", tags=["Knowledge base"])
def get_article(article_id: int, user: dict = Depends(get_current_user)) -> dict:
    with closing(connect_db()) as connection:
        row = connection.execute("SELECT * FROM knowledge_articles WHERE id = ?", (article_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Article not found")
    return dict(row)


@app.get("/api/summary", tags=["System"])
def dashboard_summary(user: dict = Depends(get_current_user)) -> dict[str, int]:
    week_ago = (datetime.now(timezone.utc) - timedelta(days=7)).isoformat()
    scope = "WHERE requester_id = ?" if user["role"] == "requester" else ""
    with closing(connect_db()) as connection:
        totals = connection.execute(
            f"""SELECT
                SUM(CASE WHEN status != 'Resolved' AND cancelled_at IS NULL AND archived_at IS NULL THEN 1 ELSE 0 END) AS open_tickets,
                SUM(CASE WHEN status = 'Resolved' AND updated_at >= ? AND archived_at IS NULL THEN 1 ELSE 0 END) AS resolved_this_week,
                SUM(CASE WHEN status != 'Resolved' AND cancelled_at IS NULL AND archived_at IS NULL AND assignee IS NULL THEN 1 ELSE 0 END) AS unassigned_tickets,
                SUM(CASE WHEN status = 'Waiting' AND cancelled_at IS NULL AND archived_at IS NULL THEN 1 ELSE 0 END) AS waiting_tickets,
                SUM(CASE WHEN status != 'Resolved' AND cancelled_at IS NULL AND archived_at IS NULL AND priority = 'High' THEN 1 ELSE 0 END) AS high_priority_tickets
            FROM tickets {scope}""",
            (week_ago, user["id"]) if scope else (week_ago,),
        ).fetchone()
    return {key: totals[key] or 0 for key in ("open_tickets", "resolved_this_week", "unassigned_tickets", "waiting_tickets", "high_priority_tickets")}


@app.get("/api/tickets", tags=["Tickets"])
def list_tickets(
    status: Literal["Open", "In progress", "Waiting", "Resolved", "Cancelled"] | None = None,
    search: str | None = Query(default=None, max_length=180),
    archived: bool = False,
    user: dict = Depends(get_current_user),
) -> list[dict]:
    clauses: list[str] = []
    values: list[str] = []
    clauses.append("tickets.archived_at IS NOT NULL" if archived else "tickets.archived_at IS NULL")
    if status != "Cancelled" and user["role"] != "requester" and not archived:
        clauses.append("tickets.cancelled_at IS NULL")
    if status == "Cancelled":
        clauses.append("tickets.cancelled_at IS NOT NULL")
    elif status:
        clauses.append("status = ?")
        values.append(status)
    if search and search.strip():
        pattern = f"%{search.strip()}%"
        clauses.append("(tickets.code LIKE ? OR tickets.title LIKE ? OR tickets.category LIKE ? OR tickets.requester LIKE ? OR COALESCE(users.full_name, tickets.assignee, '') LIKE ?)")
        values.extend([pattern] * 5)
    if user["role"] == "requester":
        clauses.append("tickets.requester_id = ?")
        values.append(user["id"])
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with closing(connect_db()) as connection:
        rows = connection.execute(
            f"SELECT tickets.*, users.full_name AS assigned_name FROM tickets LEFT JOIN users ON users.id = tickets.assignee_id {where} ORDER BY datetime(tickets.created_at) DESC, tickets.id DESC", values
        ).fetchall()
    return [ticket_to_dict(row) for row in rows]


@app.post("/api/tickets", status_code=201, tags=["Tickets"])
def create_ticket(ticket: TicketCreate, user: dict = Depends(get_current_user)) -> dict:
    if not ticket.title.strip():
        raise HTTPException(status_code=422, detail="Ticket title cannot be empty")
    if not ticket.category.strip():
        raise HTTPException(status_code=422, detail="Choose a ticket category")
    now = datetime.now(timezone.utc).isoformat()
    initials = "".join(part[0] for part in user["full_name"].split()[:2]).upper() or "IT"
    with closing(connect_db()) as connection:
        next_number = connection.execute(
            "SELECT COALESCE(MAX(CAST(SUBSTR(code, 5) AS INTEGER)), 2480) + 1 FROM tickets"
        ).fetchone()[0]
        code = f"INC-{next_number}"
        cursor = connection.execute(
            """INSERT INTO tickets
            (code, title, category, requester, initials, color, priority, status, assignee, requester_id, description, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'Open', NULL, ?, ?, ?, ?)""",
            (code, ticket.title.strip(), ticket.category, user["full_name"], initials, "blue", ticket.priority, user["id"], ticket.description.strip(), now, now),
        )
        detail = f"{code} · {ticket.title.strip()}"
        connection.execute(
            "INSERT INTO activity_events (ticket_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)",
            (cursor.lastrowid, user["full_name"], "created", detail, now),
        )
        connection.commit()
        row = connection.execute("SELECT tickets.*, users.full_name AS assigned_name FROM tickets LEFT JOIN users ON users.id = tickets.assignee_id WHERE tickets.id = ?", (cursor.lastrowid,)).fetchone()
    return ticket_to_dict(row)


@app.post("/api/tickets/{ticket_pk}/cancel", tags=["Tickets"])
def cancel_ticket(ticket_pk: int, user: dict = Depends(get_current_user)) -> dict:
    if user["role"] != "requester":
        raise HTTPException(status_code=403, detail="Only the requester can withdraw this request")
    now = datetime.now(timezone.utc).isoformat()
    with closing(connect_db()) as connection:
        row = connection.execute("SELECT * FROM tickets WHERE id = ? AND requester_id = ?", (ticket_pk, user["id"])).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Ticket not found")
        if row["status"] == "Resolved" or row["cancelled_at"] or row["archived_at"]:
            raise HTTPException(status_code=409, detail="This request can no longer be cancelled")
        connection.execute("UPDATE tickets SET cancelled_at = ?, updated_at = ? WHERE id = ?", (now, now, ticket_pk))
        connection.execute("INSERT INTO activity_events (ticket_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)", (ticket_pk, user["full_name"], "withdrew request", f"{row['code']} · {row['title']}", now))
        connection.commit()
        updated = connection.execute("SELECT tickets.*, users.full_name AS assigned_name FROM tickets LEFT JOIN users ON users.id = tickets.assignee_id WHERE tickets.id = ?", (ticket_pk,)).fetchone()
    return ticket_to_dict(updated)


@app.get("/api/tickets/{ticket_pk}", tags=["Tickets"])
def get_ticket(ticket_pk: int, user: dict = Depends(get_current_user)) -> dict:
    with closing(connect_db()) as connection:
        row = connection.execute("SELECT tickets.*, users.full_name AS assigned_name FROM tickets LEFT JOIN users ON users.id = tickets.assignee_id WHERE tickets.id = ?", (ticket_pk,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Ticket not found")
    if user["role"] == "requester" and row["requester_id"] != user["id"]:
        raise HTTPException(status_code=404, detail="Ticket not found")
    return ticket_to_dict(row)


@app.get("/api/tickets/{ticket_pk}/comments", tags=["Tickets"])
def list_ticket_comments(ticket_pk: int, user: dict = Depends(get_current_user)) -> list[dict]:
    with closing(connect_db()) as connection:
        ticket = connection.execute("SELECT id, requester_id, cancelled_at FROM tickets WHERE id = ?", (ticket_pk,)).fetchone()
        if ticket is None or (user["role"] == "requester" and ticket["requester_id"] != user["id"]):
            raise HTTPException(status_code=404, detail="Ticket not found")
        rows = connection.execute(
            """SELECT ticket_comments.id, ticket_comments.body, ticket_comments.created_at,
            users.id AS user_id, users.full_name, users.role
            FROM ticket_comments JOIN users ON users.id = ticket_comments.user_id
            WHERE ticket_comments.ticket_id = ? ORDER BY ticket_comments.id""",
            (ticket_pk,),
        ).fetchall()
    return [{"id": row["id"], "user_id": row["user_id"], "name": row["full_name"], "role": row["role"], "body": row["body"], "created_at": row["created_at"]} for row in rows]


@app.post("/api/tickets/{ticket_pk}/comments", status_code=201, tags=["Tickets"])
def create_ticket_comment(ticket_pk: int, comment: TicketCommentCreate, user: dict = Depends(get_current_user)) -> dict:
    body = comment.body.strip()
    if not body:
        raise HTTPException(status_code=422, detail="Reply cannot be empty")
    now = datetime.now(timezone.utc).isoformat()
    with closing(connect_db()) as connection:
        ticket = connection.execute("SELECT id, requester_id, code, title, cancelled_at, archived_at FROM tickets WHERE id = ?", (ticket_pk,)).fetchone()
        if ticket is None or (user["role"] == "requester" and ticket["requester_id"] != user["id"]):
            raise HTTPException(status_code=404, detail="Ticket not found")
        if ticket["cancelled_at"]:
            raise HTTPException(status_code=409, detail="This request has been withdrawn and cannot receive replies")
        if ticket["archived_at"]:
            raise HTTPException(status_code=409, detail="Restore this ticket before adding replies")
        cursor = connection.execute(
            "INSERT INTO ticket_comments (ticket_id, user_id, body, created_at) VALUES (?, ?, ?, ?)",
            (ticket_pk, user["id"], body, now),
        )
        connection.execute("UPDATE tickets SET updated_at = ? WHERE id = ?", (now, ticket_pk))
        connection.execute(
            "INSERT INTO activity_events (ticket_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)",
            (ticket_pk, user["full_name"], "replied to", f"{ticket['code']} · {ticket['title']}", now),
        )
        connection.commit()
    return {"id": cursor.lastrowid, "user_id": user["id"], "name": user["full_name"], "role": user["role"], "body": body, "created_at": now}


@app.patch("/api/tickets/{ticket_pk}", tags=["Tickets"])
def update_ticket(ticket_pk: int, changes: TicketUpdate, user: dict = Depends(require_staff)) -> dict:
    updates = changes.dict(exclude_unset=True)
    if any(value is None for key, value in updates.items() if key != "assignee_id"):
        raise HTTPException(status_code=422, detail="Status and priority cannot be empty")
    if updates.get("assignee_id") == -1:
        updates.pop("assignee_id")
    if not updates:
        raise HTTPException(status_code=400, detail="Provide a status, priority, or assignee to update")
    if "assignee_id" in updates:
        if updates["assignee_id"] is None:
            updates["assignee"] = None
        else:
            with closing(connect_db()) as connection:
                assignee_row = connection.execute(
                    "SELECT id, full_name FROM users WHERE id = ? AND role IN ('admin', 'agent')",
                    (updates["assignee_id"],),
                ).fetchone()
            if assignee_row is None:
                raise HTTPException(status_code=422, detail="Choose an active support agent")
            updates["assignee"] = assignee_row["full_name"]
    updates["updated_at"] = datetime.now(timezone.utc).isoformat()
    assignments = ", ".join(f"{column} = ?" for column in updates)
    with closing(connect_db()) as connection:
        before = connection.execute("SELECT * FROM tickets WHERE id = ?", (ticket_pk,)).fetchone()
        if before is None:
            raise HTTPException(status_code=404, detail="Ticket not found")
        if before["archived_at"] or before["cancelled_at"]:
            raise HTTPException(status_code=409, detail="Restore this ticket before editing it")
        cursor = connection.execute(
            f"UPDATE tickets SET {assignments} WHERE id = ?", [*updates.values(), ticket_pk]
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Ticket not found")
        row = connection.execute("SELECT tickets.*, users.full_name AS assigned_name FROM tickets LEFT JOIN users ON users.id = tickets.assignee_id WHERE tickets.id = ?", (ticket_pk,)).fetchone()
        if "assignee_id" in updates and (before["assignee_id"] != row["assignee_id"] or before["assignee"] != row["assignee"]):
            assigned_name = row["assigned_name"] or row["assignee"]
            assignment_action = f"assigned to {assigned_name}" if assigned_name else "unassigned"
            connection.execute(
                "INSERT INTO activity_events (ticket_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)",
                (ticket_pk, user["full_name"], assignment_action, f"{row['code']} · {row['title']}", updates["updated_at"]),
            )
        for field, value in updates.items():
            if field in ("updated_at", "assignee", "assignee_id") or before[field] == value:
                continue
            action = f"changed {field.replace('_', ' ')} to {value}"
            connection.execute(
                "INSERT INTO activity_events (ticket_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)",
                (ticket_pk, user["full_name"], action, f"{row['code']} · {row['title']}", updates["updated_at"]),
            )
        connection.commit()
    return ticket_to_dict(row)


def archive_ticket_record(ticket_pk: int, user: dict) -> dict:
    now = datetime.now(timezone.utc).isoformat()
    with closing(connect_db()) as connection:
        ticket = connection.execute("SELECT * FROM tickets WHERE id = ?", (ticket_pk,)).fetchone()
        if ticket is None:
            raise HTTPException(status_code=404, detail="Ticket not found")
        if user["role"] == "requester" and ticket["requester_id"] != user["id"]:
            raise HTTPException(status_code=404, detail="Ticket not found")
        if ticket["archived_at"]:
            raise HTTPException(status_code=409, detail="This ticket is already archived")
        if ticket["cancelled_at"]:
            raise HTTPException(status_code=409, detail="A withdrawn request cannot be archived")
        connection.execute("UPDATE tickets SET archived_at = ?, updated_at = ? WHERE id = ?", (now, now, ticket_pk))
        connection.execute("INSERT INTO activity_events (ticket_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)", (ticket_pk, user["full_name"], "archived", f"{ticket['code']} · {ticket['title']}", now))
        connection.commit()
        row = connection.execute("SELECT tickets.*, users.full_name AS assigned_name FROM tickets LEFT JOIN users ON users.id = tickets.assignee_id WHERE tickets.id = ?", (ticket_pk,)).fetchone()
    return ticket_to_dict(row)


@app.delete(
    "/api/tickets/{ticket_pk}",
    tags=["Tickets"],
    summary="Delete or withdraw a ticket",
    description="Requesters can withdraw their own unresolved requests. Support staff can soft-delete by archiving; ticket history is retained.",
)
def delete_ticket(ticket_pk: int, user: dict = Depends(get_current_user)) -> dict:
    """Withdraw a request or soft-delete a support ticket while retaining history."""
    if user["role"] != "requester":
        return archive_ticket_record(ticket_pk, user)

    now = datetime.now(timezone.utc).isoformat()
    with closing(connect_db()) as connection:
        ticket = connection.execute(
            "SELECT * FROM tickets WHERE id = ? AND requester_id = ?",
            (ticket_pk, user["id"]),
        ).fetchone()
        if ticket is None:
            raise HTTPException(status_code=404, detail="Ticket not found")
        if ticket["status"] == "Resolved" or ticket["cancelled_at"] or ticket["archived_at"]:
            raise HTTPException(status_code=409, detail="This request can no longer be withdrawn")
        connection.execute(
            "UPDATE tickets SET cancelled_at = ?, updated_at = ? WHERE id = ?",
            (now, now, ticket_pk),
        )
        connection.execute(
            "INSERT INTO activity_events (ticket_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)",
            (ticket_pk, user["full_name"], "withdrew request", f"{ticket['code']} · {ticket['title']}", now),
        )
        connection.commit()
        row = connection.execute(
            "SELECT tickets.*, users.full_name AS assigned_name FROM tickets LEFT JOIN users ON users.id = tickets.assignee_id WHERE tickets.id = ?",
            (ticket_pk,),
        ).fetchone()
    return ticket_to_dict(row)


@app.delete(
    "/api/tickets/{ticket_pk}/permanent",
    tags=["Tickets"],
    summary="Permanently delete a ticket",
    description="Administrator-only deletion. This permanently removes the ticket and its related comments and activity history.",
)
def permanently_delete_ticket(ticket_pk: int, user: dict = Depends(require_admin)) -> dict:
    """Permanently remove a ticket and its dependent history; administrators only."""
    with closing(connect_db()) as connection:
        ticket = connection.execute("SELECT id, code, title FROM tickets WHERE id = ?", (ticket_pk,)).fetchone()
        if ticket is None:
            raise HTTPException(status_code=404, detail="Ticket not found")
        connection.execute("DELETE FROM tickets WHERE id = ?", (ticket_pk,))
        connection.commit()
    return {"deleted": True, "ticket_pk": ticket_pk, "id": ticket["code"], "title": ticket["title"]}


@app.post("/api/tickets/{ticket_pk}/archive", tags=["Tickets"])
def archive_ticket(ticket_pk: int, user: dict = Depends(get_current_user)) -> dict:
    """Archive a ticket; requesters may archive only their own tickets."""
    if user["role"] not in ("requester", "agent", "admin"):
        raise HTTPException(status_code=403, detail="You cannot archive this ticket")
    return archive_ticket_record(ticket_pk, user)


@app.post("/api/tickets/{ticket_pk}/restore", tags=["Tickets"])
def restore_ticket(ticket_pk: int, user: dict = Depends(get_current_user)) -> dict:
    now = datetime.now(timezone.utc).isoformat()
    with closing(connect_db()) as connection:
        ticket = connection.execute("SELECT * FROM tickets WHERE id = ?", (ticket_pk,)).fetchone()
        if ticket is None:
            raise HTTPException(status_code=404, detail="Ticket not found")
        if user["role"] == "requester" and ticket["requester_id"] != user["id"]:
            raise HTTPException(status_code=404, detail="Ticket not found")
        if not ticket["archived_at"]:
            raise HTTPException(status_code=409, detail="This ticket is not archived")
        connection.execute("UPDATE tickets SET archived_at = NULL, updated_at = ? WHERE id = ?", (now, ticket_pk))
        connection.execute("INSERT INTO activity_events (ticket_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)", (ticket_pk, user["full_name"], "restored", f"{ticket['code']} · {ticket['title']}", now))
        connection.commit()
        row = connection.execute("SELECT tickets.*, users.full_name AS assigned_name FROM tickets LEFT JOIN users ON users.id = tickets.assignee_id WHERE tickets.id = ?", (ticket_pk,)).fetchone()
    return ticket_to_dict(row)
