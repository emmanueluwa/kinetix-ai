from fastapi import APIRouter

from app.api.v1 import photos

api_router = APIRouter()
api_router.include_router(photos.router)

router = api_router
