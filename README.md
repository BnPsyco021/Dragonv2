# MotoGPS 🏍️

Site de GPS para motoboy: salva endereços com nome e número e gera rotas de **bike, moto ou carro**.

## Como abrir

**Jeito fácil (Windows):** dê dois cliques em `iniciar.bat`. Ele sobe um servidor local em `http://localhost:8080` e abre o navegador. O script usa o Node.js (`servidor.js`, sem dependências) e, se não achar, tenta o Python.

> ⚠️ Abrir o `index.html` com dois cliques também mostra o mapa, mas alguns navegadores bloqueiam GPS e busca de endereços em `file://`. Use o `iniciar.bat` para tudo funcionar.

Se preferir na mão:

```bash
node servidor.js 8080
# depois abra http://localhost:8080
```

Ou, sem Node:

```bash
python -m http.server 8080
```

Para usar no celular na mesma rede Wi-Fi: rode o servidor e abra `http://SEU-IP:8080` no celular (o GPS do celular exige HTTPS ou localhost na maioria dos navegadores; em rede local pode ser bloqueado).

## O que dá pra fazer

- **Salvar locais** com nome, endereço, número, bairro, cidade, complemento, telefone e observações.
- **Marcar o ponto no mapa** para o local ficar com coordenada exata (ou deixar só o endereço, que o site procura na hora).
- **Buscar endereço ou local** na barra do topo (busca no OpenStreetMap + seus locais salvos).
- **Gerar rota** tocando em um local salvo, num pino do mapa ou num resultado da busca. O site pergunta: **🚲 Bike, 🏍️ Moto ou 🚗 Carro?**
- **Escolher a saída** antes de traçar: sua localização atual, outro local salvo ou o centro do mapa (útil quanto o GPS não pega).
- **Passo a passo** com distância, tempo estimado e **hora de chegada**.
- **Navegação** com sua posição em tempo real, próxima instrução centralizada na tela, voz (opcional) e barra de progresso.
- **Atalhos úteis** no menu `⋯` de cada local: ligar, WhatsApp, copiar endereço, ver no mapa, editar e excluir.
- **Estilo do mapa** claro/escuro no botão 🌙.
- Funciona como app (PWA) quando servido por HTTPS ou localhost: dá para "Adicionar à tela inicial".

## Onde ficam os dados

Tudo é salvo no **localStorage do seu navegador** — nada vai para servidor nenhum. Se limpar os dados do site, os locais somem (não há backup automático).

## Tecnologias usadas (todas gratuitas, sem chave de API)

| Função | Serviço |
| --- | --- |
| Mapa | Leaflet + tiles Esri Dark Gray (escuro) e OpenStreetMap (claro) |
| Busca e geocodificação | Nominatim (OpenStreetMap) |
| Rotas | Valhalla (público) com fallback OSRM |
| Rotas — perfis | bike (`bicycle`), moto (`motorcycle`/`motor_scooter`), carro (`auto`) |

Se os dois serviços de rota falharem (sem internet, por exemplo), o site ainda mostra uma **estimativa em linha reta** avisando que é aproximada.

## Limites conhecidos

- Serviços públicos de rota e busca têm limite de uso; para uso pesado, troque as URLs em `CFG` no topo do `app.js` por um provedor com chave.
- A navegação usa o GPS do aparelho; em computador ela fica imprecisa.
- O traçado de bike/moto depende do perfil disponível no servidor público. Quando um perfil não existe, o site cai para o próximo disponível.

## Para atualizar o site

Se você editar `index.html`, `styles.css` ou `app.js` e o navegador continuar mostrando a versão antiga, troque a versão do cache no topo do `sw.js` (`motogps-v1` → `motogps-v2`).
