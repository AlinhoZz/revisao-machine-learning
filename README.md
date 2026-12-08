# Revisão de Machine Learning

Site de estudo para a 2ª avaliação de Machine Learning. É um arquivo HTML só, sem instalação: abra no navegador e estude.

**Acesse:** https://alinhozz.github.io/revisao-machine-learning/

## O que tem

- **Revisão interativa:** cada tema com explicação curta, fórmula e um simulador para mexer: média × mediana, `train_test_split` com `stratify`, sobreajuste × subajuste, reta de mínimos quadrados, sigmoide com limiar, KNN, Gini e entropia, K-means com silhueta.
- **Calculadoras com a conta substituída:** matriz de confusão (acurácia, precisão, recall e F1), MAE, MSE, RMSE e R², e um gerador de exercícios com correção.
- **Conteúdos um a um:** os 34 tópicos da ementa, com busca e caixas para riscar o que já revisou.
- **Python no navegador:** 26 células editáveis com NumPy, Pandas, scikit-learn e Matplotlib (via [Pyodide](https://pyodide.org)), um laboratório com 4 exercícios e soluções, e realce de sintaxe no tema Dracula.
- **Editor turbinado:** autocompletar (NumPy, Pandas, Matplotlib, scikit-learn, variáveis do código) com explicação curta de cada função, parênteses e aspas que fecham sozinhos, e faíscas com contador de combo ao digitar.
- **Efeitos:** confete ao acertar questões e marcar conteúdos, animações ao rolar. Dá para desligar no botão “Efeitos”.
- **Tutor com IA (Gemini):** botão “Perguntar à IA” em cada tema, em cada conteúdo e em cada editor de Python. A IA já recebe o material daquele tema e responde em português, com contas passo a passo e código.
- **Rascunho:** painel para anotações e um quadro para desenhar com mouse, caneta ou dedo.
- **Quiz final** com 18 questões comentadas.

## Conteúdos cobertos

Fundamentos (dataset, instância, atributos, alvo, supervisionada, não supervisionada, reforço) · EDA, NumPy, Pandas, Matplotlib e Seaborn · dados ausentes, duplicatas, outliers, média e mediana · distribuição, correlação e causalidade · `StandardScaler` · treino, validação e teste · vazamento de dados · sobreajuste e subajuste · baseline · regressão linear · regressão logística · KNN · árvore de decisão · K-means e outras tarefas sem rótulo · matriz de confusão e métricas de classificação e de regressão.

## Como ativar a IA para todo mundo (grátis)

O site fala com o Gemini por um intermediário gratuito na Cloudflare, que guarda a chave escondida e, se o modelo principal estiver sobrecarregado, tenta sozinho um modelo mais leve. Para testar, abra `https://SEU-WORKER.workers.dev/diag`. Sem ele, cada pessoa pode colar a própria chave gratuita no painel da IA.

1. **Chave do Gemini:** em [aistudio.google.com/apikey](https://aistudio.google.com/apikey), clique em *Create API key* e copie a chave. Não ative cobrança: assim o uso fica sempre no plano gratuito.
2. **Worker na Cloudflare:** crie uma conta grátis em [dash.cloudflare.com](https://dash.cloudflare.com), vá em *Workers & Pages* → *Create* → *Start with Hello World* → *Deploy* e depois *Edit code*. Apague o código de exemplo, cole o conteúdo de [`worker/gemini-proxy.js`](worker/gemini-proxy.js) e clique em *Deploy*.
3. **Guardar a chave:** no Worker, abra *Settings* → *Variables and Secrets* → *Add*, escolha o tipo **Secret**, nome `GEMINI_KEY`, cole a chave e salve.
4. **Ligar o site:** copie o endereço do Worker (algo como `https://nome.seu-usuario.workers.dev`) e cole em [`config.js`](config.js), entre as aspas de `window.ML_AI_PROXY`.

O Worker só aceita pedidos de `https://alinhozz.github.io` e limita as perguntas por pessoa. Para outro endereço, edite `ALLOWED_ORIGINS` no código do Worker.

## Observações

- O Python é baixado na primeira execução de uma célula, então precisa de internet; o resto funciona offline.
- Marcações, anotações e edições de código ficam salvas no navegador de cada pessoa.
- No plano gratuito do Gemini, o Google pode usar as conversas para melhorar os produtos dele. Não envie dados pessoais no chat.
- Exemplos e dataset (`alunos.csv`) são fictícios. Confira sempre a notação usada pelo professor, por exemplo a ordem das linhas e colunas da matriz de confusão.
