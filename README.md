# Smart IT Support & Complaint Management System

A service desk application for submitting, prioritizing, assigning, and tracking IT support requests.

## Included workflows

- Account registration and sign-in with requester, agent, and administrator roles
- Persistent ticket creation, search, status and priority updates, agent assignment, replies, and staff-only archive/restore
- Requester access limited to their own tickets; support staff can manage the team queue
- Live dashboard counts, activity, notification panel, and API/database health checks
- Searchable self-service knowledge base and account/team settings
- SQLite database initialized automatically with starter tickets and help articles

## Stack

- Frontend: React, Vite, and plain CSS
- Backend: FastAPI
- Local database: SQLite (`backend/data/support.db`, created automatically)

## Ticket API

- `POST /api/auth/register` and `POST /api/auth/login` — create an account or sign in
- `GET /api/auth/me` and `POST /api/auth/logout` — inspect or end the current session
- `GET /api/users` and `PATCH /api/users/{user_id}/role` — staff directory and administrator role management
- `GET /api/tickets` — list tickets; supports `status`, `search`, and staff-only `archived=true` query parameters
- `POST /api/tickets` — create a ticket
- `GET /api/tickets/{ticket_pk}` — view one ticket
- `PATCH /api/tickets/{ticket_pk}` — update status, priority, or assignee
- `DELETE /api/tickets/{ticket_pk}` — requester withdrawal for their own unresolved tickets, or staff archive; history is retained
- `POST /api/tickets/{ticket_pk}/archive` and `POST /api/tickets/{ticket_pk}/restore` — archive or restore tickets; requesters can manage only their own tickets, while support staff can manage the team queue
- `DELETE /api/tickets/{ticket_pk}/permanent` — administrator-only permanent deletion, including the ticket's comments and activity history
- `GET/POST /api/tickets/{ticket_pk}/comments` — read and add ticket replies
- `GET /api/articles` — search help articles
- `GET /api/activity` — recent ticket events
- `GET /api/summary` — current ticket counts for the dashboard
- `GET /health` — API and database health

Protected endpoints use a bearer session token. The first registered account becomes the administrator; later registrations start as requesters. Administrators can promote accounts to agent or administrator in Settings.

## Run locally

### Frontend

```powershell
cd frontend
npm install
npm run dev
```

### Backend

```powershell
cd backend
python -m venv .venv
.venv\Scripts\Activate.ps1
.venv\Scripts\python.exe -m pip install -r requirements.txt
.venv\Scripts\python.exe -m uvicorn app.main:app --reload
```

The API health check is available at `http://127.0.0.1:8000/health` and interactive Swagger docs at `http://127.0.0.1:8000/docs`.
