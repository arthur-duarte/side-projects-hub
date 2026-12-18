# Relatório+ IA
Desenvolvido por Arthur Henrique Soares Sales Duarte.
Aplicação responsiva, preenchimento manual independente da IA, Gemini com revisão obrigatória, relatórios por competência, preferências locais e impressão A4.

## Implantação
Importe o repositório na Vercel, selecione relatorio-mais como diretório raiz e framework Other. Selecione a branch de produção relatorio-mais (não main). Configure GEMINI_API_KEY nas variáveis de ambiente. GEMINI_MODEL (padrão gemini-3.8-flash) e GEMINI_FALLBACK_MODELS (padrão gemini-3.5-flash-lite,gemini-4-hydrogen) permitem escolher modelos com JSON estruturado disponíveis na conta. O nível LOW é aplicado aos modelos 3.8 Flash e 4 Hydrogen; a API limita o prazo, valida o JSON e alterna de modelo sem repetir chamadas ao mesmo modelo. Os logs registram apenas status, modelo e duração, nunca o relato, áudio ou chave. Antes de ativar a IA, proteja a implantação com autenticação e limites de uso; a API não implementa autenticação própria. Nunca inclua a chave no Git. Não envie dados pessoais de crianças ou famílias ao Gemini.
O armazenamento é local por navegador, sem sincronização. A chamada real à IA e a impressão em navegadores distintos ainda precisam de validação. Abra index.html para uso manual local ou use vercel dev para a API.
