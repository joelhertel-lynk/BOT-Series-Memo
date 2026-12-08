FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY bot ./bot
COPY main.py .
# El catálogo (data/) conviene montarlo como volumen para no re-subir los PDFs en cada reinicio.
VOLUME ["/app/data"]
CMD ["python", "main.py"]
